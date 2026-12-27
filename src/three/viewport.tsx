'use client';

import { GizmoHelper, GizmoViewport, Grid } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useControls } from 'leva';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useGeneratedWorld } from '@/hooks/use-generated-world';
import { QUALITY_LEVELS, type QualityLevel } from '@/config/constants';
import { on, viewportRuntime } from '@/lib/bus';
import { AdaptiveQuality } from '@/lib/render-quality';
import { captureScreenshot, exportGLTF, exportOBJ } from '@/services/exporters';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld } from '@/types/world';
import { CameraRig } from './camera-rig';
import { Compile } from './compile';
import { Film } from './film';
import { SCENE_TONE_MAPPING } from './shaders';
import { WorldScene } from './world-scene';

function PerfTracker() {
  const gl = useThree((s) => s.gl);
  const adaptive = useRef(new AdaptiveQuality());

  // Accumulate render info across the whole frame (main pass + gizmo pass),
  // reading it at the start of the next one.
  useEffect(() => {
    gl.info.autoReset = false;
    return () => {
      gl.info.autoReset = true;
    };
  }, [gl]);

  useFrame((_, delta) => {
    // Smooth the time per frame, not its inverse: a burst of short frames would
    // otherwise count for far more than the long one before it.
    viewportRuntime.frameMs = viewportRuntime.frameMs * 0.94 + Math.min(delta, 1) * 60;
    viewportRuntime.fps = 1000 / Math.max(viewportRuntime.frameMs, 0.1);
    viewportRuntime.drawCalls = gl.info.render.calls;
    viewportRuntime.triangles = gl.info.render.triangles;
    viewportRuntime.geometries = gl.info.memory.geometries;
    viewportRuntime.textures = gl.info.memory.textures;
    gl.info.reset();

    const { autoQuality, quality, set } = useUIStore.getState();
    const next = adaptive.current.sample(
      delta,
      viewportRuntime.fps,
      quality,
      autoQuality,
      !document.hidden,
    );
    if (next) {
      set({ quality: next });
      useProjectStore
        .getState()
        .log('warn', `Sustained low FPS — auto quality stepped down to “${next}”`);
    }
  });
  return null;
}

/** Keeps track of the ground under the pointer, for the coordinate readout. */
function PointerProbe({ gen }: { gen: GeneratedWorld }) {
  const { gl, camera } = useThree();
  const pointer = useRef<THREE.Vector2 | null>(null);
  const wait = useRef(0);
  useEffect(() => {
    const canvas = gl.domElement;
    const move = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      pointer.current = new THREE.Vector2(
        ((e.clientX - box.left) / box.width) * 2 - 1,
        1 - ((e.clientY - box.top) / box.height) * 2,
      );
    };
    const leave = () => {
      pointer.current = null;
      viewportRuntime.cursor = null;
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerleave', leave);
    return () => {
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerleave', leave);
      leave();
    };
  }, [gl]);

  const ray = useMemo(() => new THREE.Raycaster().ray, []);
  const at = useMemo(() => new THREE.Vector3(), []);
  useFrame((_, delta) => {
    wait.current -= delta;
    if (!pointer.current || wait.current > 0) return;
    wait.current = 0.08;
    ray.origin.setFromMatrixPosition(camera.matrixWorld);
    ray.direction
      .set(pointer.current.x, pointer.current.y, 0.5)
      .unproject(camera)
      .sub(ray.origin)
      .normalize();
    // March until the ray is below ground, then halve the last step.
    const above = (t: number) => {
      ray.at(t, at);
      return at.y - gen.heightAt(at.x, at.z);
    };
    let [near, far] = [0, 0];
    let hit = false;
    for (let t = 2; t < gen.size * 3; t *= 1.04) {
      near = far;
      far = t;
      if (above(t) <= 0) {
        hit = true;
        break;
      }
    }
    if (hit)
      for (let i = 0; i < 9; i++) {
        const middle = (near + far) / 2;
        if (above(middle) > 0) near = middle;
        else far = middle;
      }
    const half = gen.size / 2;
    viewportRuntime.cursor =
      hit && Math.abs(at.x) <= half && Math.abs(at.z) <= half
        ? [at.x, gen.heightAt(at.x, at.z), at.z]
        : null;
  });
  return null;
}

/** Imperative requests (screenshot, exports) that need gl/scene access. */
function ViewportBus({ worldRef }: { worldRef: React.RefObject<THREE.Group> }) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const log = (level: 'info' | 'success' | 'error', msg: string) =>
      useProjectStore.getState().log(level, msg);
    const name = () =>
      useProjectStore
        .getState()
        .name.replace(/[^\w\- ]+/g, '')
        .trim() || 'world';
    const offs = [
      on('viewport:screenshot', async () => {
        try {
          await captureScreenshot(gl.domElement, `${name()}.png`);
          log('success', 'Screenshot saved');
        } catch (err) {
          log('error', `Screenshot failed: ${String(err)}`);
        }
      }),
      on('export:gltf', async () => {
        if (!worldRef.current) return;
        log('info', 'Baking scene to GLB…');
        try {
          await exportGLTF(worldRef.current, `${name()}.glb`);
          log('success', 'Exported GLB');
        } catch (err) {
          log('error', `GLB export failed: ${String(err)}`);
        }
      }),
      on('export:obj', () => {
        if (!worldRef.current) return;
        log('info', 'Baking scene to OBJ…');
        try {
          exportOBJ(worldRef.current, `${name()}.obj`);
          log('success', 'Exported OBJ');
        } catch (err) {
          log('error', `OBJ export failed: ${String(err)}`);
        }
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [gl, worldRef]);
  return null;
}

/** Leva-driven advanced tuning (hidden unless enabled in the command palette). */
function ViewportTuning() {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const { fieldOfView } = useControls('Camera', {
    fieldOfView: { value: 45, min: 28, max: 95, step: 1 },
  });
  useEffect(() => {
    camera.fov = fieldOfView;
    camera.updateProjectionMatrix();
  }, [fieldOfView, camera]);
  return null;
}

export default function Viewport() {
  const { world, gen } = useGeneratedWorld();
  const showGrid = useUIStore((s) => s.showGrid);
  const showGizmo = useUIStore((s) => s.showGizmo);
  const quality = useUIStore((s) => s.quality);
  const layers = useUIStore((s) => s.layers);
  const q = QUALITY_LEVELS[quality];
  const worldRef = useRef<THREE.Group>(null);
  /** Every quality level needs its own shaders, and there is no picture before they are compiled. */
  const [compiled, setCompiled] = useState<QualityLevel>();

  return (
    <div id="viewport-canvas-wrap" className="absolute inset-0">
      <Canvas
        shadows="soft"
        // Resizing empties the canvas, so that waits for the first new picture too.
        dpr={[1, QUALITY_LEVELS[compiled ?? quality].dpr]}
        frameloop={compiled === quality ? 'always' : 'never'}
        gl={{
          antialias: true,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        }}
        camera={{ fov: 45, near: 0.5, far: 9000, position: [190, 150, 190] }}
        onCreated={({ gl }) => {
          gl.toneMapping = SCENE_TONE_MAPPING;
        }}
      >
        <WorldScene world={world} gen={gen} layers={layers} exportRef={worldRef} />
        {showGrid && (
          <Grid
            position={[0, Math.max(gen.heightAt(0, 0), gen.waterLevel) + 0.3, 0]}
            args={[10, 10]}
            infiniteGrid
            cellSize={10}
            cellThickness={0.55}
            cellColor="#5a5f66"
            sectionSize={50}
            sectionThickness={1}
            sectionColor="#767c85"
            fadeDistance={620}
            fadeStrength={1.6}
            userData={{ helper: true }}
          />
        )}
        <CameraRig gen={gen} waterEnabled={world.water.enabled && layers.water} />
        {showGizmo && (
          // At priority 1 it would draw the whole scene itself, over the finished picture.
          <GizmoHelper alignment="top-right" margin={[52, 52]} renderPriority={q.film ? 2 : 1}>
            <GizmoViewport
              axisColors={['#c26e5a', '#7d9b6a', '#6a84a8']}
              labelColor="#c9ccd1"
              hideNegativeAxes
            />
          </GizmoHelper>
        )}
        {q.film > 0 && <Film focus={q.focus} samples={q.film} />}
        <PerfTracker />
        <PointerProbe gen={gen} />
        <ViewportBus worldRef={worldRef} />
        <ViewportTuning />
        <Compile key={quality} film={q.film > 0} onReady={() => setCompiled(quality)} />
      </Canvas>
    </div>
  );
}
