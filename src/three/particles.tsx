'use client';

import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { mulberry32 } from '@/lib/rng';
import type { GeneratedWorld, ParticleMode } from '@/types/world';
import { createLightPool } from './roads';
import { UNREFLECTED } from './shaders';

/** Weather fills a box around the camera; whatever leaves on one side returns on the other. */
const AREA = 300;
const HEIGHT = 130;
/** Share of the box below the camera. */
const BELOW = 0.42;

const wrap = (value: number, centre: number, span: number) =>
  value - Math.round((value - centre) / span) * span;

function Rain() {
  const count = 3200;
  const { geometry, drops } = useMemo(() => {
    const rng = mulberry32(42);
    // x, y, z, speed
    const drops = new Float32Array(count * 4);
    for (let i = 0; i < count; i++)
      drops.set(
        [(rng() - 0.5) * AREA, rng() * HEIGHT, (rng() - 0.5) * AREA, 62 + rng() * 36],
        i * 4,
      );
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 6), 3));
    return { geometry, drops };
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame(({ camera }, delta) => {
    const position = geometry.attributes.position as THREE.BufferAttribute;
    const out = position.array as Float32Array;
    const { x: cx, y: cy, z: cz } = camera.position;
    const middle = cy + HEIGHT * (0.5 - BELOW);
    const dt = Math.min(delta, 0.05);
    for (let i = 0; i < count; i++) {
      const k = i * 4;
      const speed = drops[k + 3];
      drops[k] = wrap(drops[k] + 5.5 * dt, cx, AREA);
      drops[k + 1] = wrap(drops[k + 1] - speed * dt, middle, HEIGHT);
      drops[k + 2] = wrap(drops[k + 2] + 3.6 * dt, cz, AREA);
      const o = i * 6;
      // A streak is how far the drop falls while the eye takes one look.
      const streak = speed * 0.019;
      out[o] = drops[k];
      out[o + 1] = drops[k + 1];
      out[o + 2] = drops[k + 2];
      out[o + 3] = drops[k] + 0.11;
      out[o + 4] = drops[k + 1] - streak;
      out[o + 5] = drops[k + 2] + 0.07;
    }
    position.needsUpdate = true;
  });

  return (
    <lineSegments
      geometry={geometry}
      layers={UNREFLECTED}
      frustumCulled={false}
      userData={{ helper: true }}
    >
      <lineBasicMaterial color="#aebfce" transparent opacity={0.3} depthWrite={false} />
    </lineSegments>
  );
}

const DRIFT = {
  snow: { count: 3000, color: '#f3f6f9', size: 0.34, opacity: 0.9, additive: false },
  fireflies: { count: 320, color: '#ffd77a', size: 0.42, opacity: 1, additive: true },
  embers: { count: 420, color: '#ff8a4a', size: 0.36, opacity: 0.95, additive: true },
} as const;

function DriftingPoints({
  mode,
  gen,
}: {
  mode: Exclude<ParticleMode, 'none' | 'rain'>;
  gen: GeneratedWorld;
}) {
  const config = DRIFT[mode];
  const dot = useMemo(createLightPool, []);
  useEffect(() => () => dot.dispose(), [dot]);

  const { geometry, phase, lift } = useMemo(() => {
    const rng = mulberry32(7 + mode.length);
    const position = new Float32Array(config.count * 3);
    const phase = new Float32Array(config.count);
    const lift = new Float32Array(config.count);
    for (let i = 0; i < config.count; i++) {
      const x = (rng() - 0.5) * AREA;
      const z = (rng() - 0.5) * AREA;
      lift[i] = mode === 'fireflies' ? 0.6 + rng() ** 2 * 9 : rng() * HEIGHT;
      position.set([x, gen.heightAt(x, z) + lift[i], z], i * 3);
      phase[i] = rng() * Math.PI * 2;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    return { geometry, phase, lift };
  }, [mode, config.count, gen]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame(({ clock, camera }, delta) => {
    const t = clock.elapsedTime;
    const position = geometry.attributes.position as THREE.BufferAttribute;
    const arr = position.array as Float32Array;
    const { x: cx, y: cy, z: cz } = camera.position;
    const middle = cy + HEIGHT * (0.5 - BELOW);
    const d = Math.min(delta, 0.05);
    for (let i = 0; i < config.count; i++) {
      const p = phase[i];
      const k = i * 3;
      const x = arr[k];
      const z = arr[k + 2];
      if (mode === 'fireflies') {
        arr[k] = wrap(x + Math.sin(t * 0.5 + p) * 1.2 * d, cx, AREA);
        arr[k + 2] = wrap(z + Math.cos(t * 0.4 + p) * 1.2 * d, cz, AREA);
        // They keep to the grass, wherever the ground goes.
        const goal = gen.heightAt(arr[k], arr[k + 2]) + lift[i] + Math.cos(t * 0.7 + p * 2) * 0.5;
        const moved = Math.abs(arr[k] - x) > AREA / 2 || Math.abs(arr[k + 2] - z) > AREA / 2;
        arr[k + 1] = moved ? goal : arr[k + 1] + (goal - arr[k + 1]) * Math.min(1, d * 3);
        continue;
      }
      const drift = mode === 'snow' ? Math.sin(t * 0.8 + p) * 1.1 + 1.4 : Math.sin(t + p) * 0.9;
      const rise = mode === 'snow' ? -(2.6 + Math.sin(p) * 0.9) : 4 + Math.sin(p) * 2;
      arr[k] = wrap(x + drift * d, cx, AREA);
      arr[k + 1] = wrap(arr[k + 1] + rise * d, middle, HEIGHT);
      arr[k + 2] = wrap(z + Math.cos(t * 0.6 + p) * 0.8 * d, cz, AREA);
    }
    position.needsUpdate = true;
  });

  return (
    <points
      geometry={geometry}
      layers={UNREFLECTED}
      frustumCulled={false}
      userData={{ helper: true }}
    >
      <pointsMaterial
        color={config.color}
        alphaMap={dot}
        size={config.size}
        sizeAttenuation
        transparent
        opacity={config.opacity}
        depthWrite={false}
        toneMapped={false}
        // Light added to the picture must not add the haze in front of it as well.
        fog={!config.additive}
        // Adds light but leaves alpha alone, which says how much of a pixel is lamp.
        blending={config.additive ? THREE.CustomBlending : THREE.NormalBlending}
        blendDst={THREE.OneFactor}
        blendSrcAlpha={THREE.ZeroFactor}
        blendDstAlpha={THREE.OneFactor}
      />
    </points>
  );
}

export function Particles({ mode, gen }: { mode: ParticleMode; gen: GeneratedWorld }) {
  if (mode === 'none') return null;
  if (mode === 'rain') return <Rain />;
  return <DriftingPoints key={mode} mode={mode} gen={gen} />;
}
