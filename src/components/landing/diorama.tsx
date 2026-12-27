'use client';

import { Canvas, createPortal, useFrame, useThree } from '@react-three/fiber';
import { ChevronsLeftRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import * as THREE from 'three';
import { DEFAULT_WORLD } from '@/config/constants';
import { drawWorldToCanvas } from '@/lib/minimap-draw';
import { clamp } from '@/lib/utils';
import { generateWorld } from '@/lib/worldgen';
import { Compile } from '@/three/compile';
import { SCENE_TONE_MAPPING } from '@/three/shaders';
import { WorldScene } from '@/three/world-scene';
import type { LayerVisibility, Theme } from '@/stores/ui-store';
import type { GeneratedWorld, WorldState } from '@/types/world';

/** The town on the front page. The same generator builds it as builds everybody's. */
const TOWN: WorldState = {
  ...DEFAULT_WORLD,
  seed: 90210,
  terrain: {
    style: 'rolling',
    amplitude: 12,
    frequency: 1.1,
    octaves: 4,
    waterLevel: 0.3,
    rivers: 2,
  },
  city: {
    enabled: true,
    style: 'modern',
    layout: 'organic',
    density: 0.86,
    maxFloors: 9,
    extent: 0.7,
  },
  vegetation: { enabled: true, style: 'mixed', density: 0.55 },
};
const LAYERS: LayerVisibility = {
  terrain: true,
  water: true,
  roads: true,
  buildings: true,
  vegetation: true,
  traffic: true,
  effects: true,
};

/** Paper beyond the map's edge, as a share of its width. */
const MARGIN = 0.07;

/** The town as a printed sheet: map, neatline, and a metre scale along two sides. */
function printSheet(gen: GeneratedWorld, world: WorldState, theme: Theme): HTMLCanvasElement {
  const inner = 1840;
  const edge = Math.round(inner * MARGIN);
  const px = inner + edge * 2;
  const map = document.createElement('canvas');
  map.width = map.height = inner;
  drawWorldToCanvas(gen, world, map, theme);

  const sheet = document.createElement('canvas');
  sheet.width = sheet.height = px;
  const ctx = sheet.getContext('2d')!;
  const [paper, ink] = theme === 'dark' ? ['#23282d', '#a9b1b9'] : ['#f3f5f5', '#4c565f'];
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, px, px);
  ctx.drawImage(map, edge, edge);
  ctx.strokeStyle = ctx.fillStyle = ink;
  ctx.lineWidth = 3;
  ctx.strokeRect(edge, edge, inner, inner);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(edge * 0.42, edge * 0.42, px - edge * 0.84, px - edge * 0.84);
  const family = getComputedStyle(document.body).getPropertyValue('--font-mono') || 'monospace';
  ctx.font = `30px ${family}, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const perMetre = inner / gen.size;
  for (let m = 0; m <= gen.size; m += 50) {
    const at = edge + m * perMetre;
    const long = m % 100 === 0;
    for (const side of [edge, px - edge]) {
      const out = side === edge ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(at, side);
      ctx.lineTo(at, side + out * (long ? 20 : 11));
      ctx.moveTo(side, at);
      ctx.lineTo(side + out * (long ? 20 : 11), at);
      ctx.stroke();
      if (!long) continue;
      ctx.fillText(`${m} m`, at, side + out * 44);
      ctx.save();
      ctx.translate(side + out * 44, at);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${m} m`, 0, 0);
      ctx.restore();
    }
  }
  return sheet;
}

function Sheet({
  gen,
  world,
  theme,
  into,
}: {
  gen: GeneratedWorld;
  world: WorldState;
  theme: Theme;
  into: THREE.Scene;
}) {
  const texture = useMemo(() => {
    const t = new THREE.CanvasTexture(printSheet(gen, world, theme));
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 16;
    return t;
  }, [gen, world, theme]);
  useEffect(() => () => texture.dispose(), [texture]);
  useEffect(() => {
    into.background = new THREE.Color(theme === 'dark' ? '#15181c' : '#dde2e5');
  }, [into, theme]);
  const size = gen.size * (1 + MARGIN * 2);
  return createPortal(
    <mesh rotation-x={-Math.PI / 2} position-y={gen.heightAt(0, 0)}>
      <planeGeometry args={[size, size]} />
      <meshBasicMaterial map={texture} toneMapped={false} />
    </mesh>,
    into,
  );
}

/** Draws the sheet left of the divider and the world right of it, through one camera. */
function SplitView({
  split,
  sheet,
  still,
  onReady,
}: {
  split: { current: number };
  sheet: THREE.Scene;
  still: boolean;
  onReady: () => void;
}) {
  const size = useThree((s) => s.size);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const time = useRef(0);
  const frames = useRef(0);

  useFrame(({ gl, scene }, delta) => {
    time.current += still ? 0 : Math.min(delta, 0.05);
    // A slow swing, so depth shows without anybody touching anything.
    const wide = size.width / size.height;
    const turn = 0.72 + Math.sin(time.current * 0.11) * 0.2;
    const away = 330 * Math.max(1, 1.35 / wide);
    camera.position.set(Math.sin(turn) * away, away * 0.62, Math.cos(turn) * away);
    // Beside a title block the town sits right of centre; on a phone, in the middle.
    camera.setViewOffset(
      size.width,
      size.height,
      wide > 1.3 ? -size.width * 0.07 : 0,
      size.height * 0.015,
      size.width,
      size.height,
    );
    camera.lookAt(0, 6, 0);

    const x = Math.round(size.width * split.current);
    gl.setScissorTest(true);
    if (x > 0) {
      gl.setScissor(0, 0, x, size.height);
      gl.render(sheet, camera);
    }
    if (x < size.width) {
      gl.setScissor(x, 0, size.width - x, size.height);
      gl.render(scene, camera);
    }
    gl.setScissorTest(false);
    if (++frames.current === 2) onReady();
  }, 1);
  return null;
}

/**
 * The front page's demonstration: one town, printed flat on one side of a
 * divider and built on the other. Dragging the divider turns map into world.
 */
export default function Diorama({ theme, still }: { theme: Theme; still: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const split = useRef(0.5);
  const [share, setShare] = useState(0.5);
  const [compiled, setCompiled] = useState(false);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(true);
  const sheet = useMemo(() => new THREE.Scene(), []);
  const world = useMemo<WorldState>(
    () => ({
      ...TOWN,
      lighting: {
        preset: theme === 'dark' ? 'night' : 'day',
        fog: 0,
        exposure: theme === 'dark' ? 1.3 : 1.05,
      },
    }),
    [theme],
  );
  const gen = useMemo(() => generateWorld(world), [world]);

  // Nothing is drawn while the scene is scrolled out of sight.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const place = (value: number) => {
    split.current = clamp(value, 0, 1);
    setShare(split.current);
  };
  const drag = (e: PointerEvent<HTMLElement>) => {
    const box = wrap.current?.getBoundingClientRect();
    if (box && e.currentTarget.hasPointerCapture(e.pointerId))
      place((e.clientX - box.left) / box.width);
  };
  const key = (e: KeyboardEvent) => {
    const to = {
      ArrowLeft: split.current - 0.05,
      ArrowRight: split.current + 0.05,
      Home: 0,
      End: 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    place(to);
  };

  return (
    <div ref={wrap} className="absolute inset-0 overflow-hidden">
      <Canvas
        shadows
        dpr={[1, 1.5]}
        frameloop={!visible || !compiled ? 'never' : still ? 'demand' : 'always'}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        camera={{ fov: 32, near: 2, far: 9000 }}
        onCreated={({ gl }) => {
          gl.toneMapping = SCENE_TONE_MAPPING;
        }}
        className="transition-opacity duration-700"
        style={{ opacity: ready ? 1 : 0 }}
        aria-hidden
      >
        {/* Lamps fade on when the theme changes; without animation the scene starts afresh instead. */}
        <WorldScene key={still ? theme : 'moving'} world={world} gen={gen} layers={LAYERS} />
        <Sheet gen={gen} world={world} theme={theme} into={sheet} />
        <SplitView split={split} sheet={sheet} still={still} onReady={() => setReady(true)} />
        {still && <Redraw deps={[share, theme, compiled]} />}
        <Compile film={false} onReady={() => setCompiled(true)} />
      </Canvas>
      {ready && (
        <div
          className="pointer-events-none absolute inset-y-0 w-0"
          style={{ left: `${share * 100}%` }}
        >
          <div className="absolute inset-y-0 -left-px w-0.5 bg-accent" />
          <button
            type="button"
            role="slider"
            aria-label="How much of the town is shown as a flat map"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
            onPointerDown={(e) => {
              e.preventDefault();
              e.currentTarget.focus();
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={drag}
            onKeyDown={key}
            // Above the title block on wide screens, so it can be dragged all the way left.
            className="pointer-events-auto absolute left-0 top-[38%] flex h-10 w-10 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center rounded bg-accent text-accent-fg lg:top-[14%]"
          >
            <ChevronsLeftRight size={18} />
          </button>
        </div>
      )}
    </div>
  );
}

/** Without animation, frames are drawn only when something changed. */
function Redraw({ deps }: { deps: unknown[] }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    // Textures and shaders arrive over the first few frames.
    let left = 5;
    let raf = 0;
    const again = () => {
      invalidate();
      if (--left > 0) raf = requestAnimationFrame(again);
    };
    again();
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return null;
}
