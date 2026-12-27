import * as THREE from 'three';
import { TERRAIN_PALETTES } from '@/config/constants';
import { SimplexNoise } from '@/lib/noise';
import { groundsOf } from '@/lib/worldgen/regions';
import type { GeneratedWorld, WorldState } from '@/types/world';

export interface GroundColors {
  /** Linear RGB at every heightfield sample. */
  rgb: Float32Array;
  /** 0 soil and grass, 1 bare rock. */
  rock: Float32Array;
  /** What the ground is made of where nothing grows: along walls and curbs, and between houses in a town. */
  soil: THREE.Color;
  /** Towns here pave that ground with slabs. */
  slabs: boolean;
  /** How much grass grows here, 0..1, before streets and buildings are cut out. */
  grass: Float32Array;
  /** The average ground nobody has paved, which carries on around the map. */
  open: THREE.Color;
}

const cache = new WeakMap<GeneratedWorld, { key: string; colors: GroundColors }>();

/** Ground color at every sample. The terrain and the grass on it both read this. */
export function groundColors(gen: GeneratedWorld, world: WorldState): GroundColors {
  const key = `${world.terrain.style}|${world.terrain.amplitude}|${world.seed}|${world.water.enabled}`;
  const cached = cache.get(gen);
  if (cached?.key === key) return cached.colors;

  const { size, res, heights, cuts } = gen;
  const place = !!gen.geo;
  // Real places keep a temperate palette; the style presets describe invented land.
  const stops = TERRAIN_PALETTES[place ? 'plains' : world.terrain.style].stops.map(
    (hex) => new THREE.Color(hex),
  );
  const rockTone = stops[3];
  const dry = new THREE.Color('#a39564');
  const lush = new THREE.Color('#58713a');
  const wetSoil = stops[0].clone().multiplyScalar(0.62);
  const beach = new THREE.Color('#dccdaa');
  const local = gen.paved && groundsOf(gen.geo);
  const soil = local ? new THREE.Color(local.yard) : dry.clone().lerp(rockTone, 0.4);
  const amp = Math.max(1, world.terrain.amplitude);
  const cell = size / (res - 1);
  const patches = new SimplexNoise(world.seed ^ 0x5eed);
  const n = heights.length;
  const rgb = new Float32Array(n * 3);
  const rock = new Float32Array(n);
  const grass = new Float32Array(n);
  const arid = !place && world.terrain.style === 'canyon' ? 0.12 : 1;
  const c = new THREE.Color();
  const wild = new THREE.Color();
  const open = new THREE.Color(0, 0, 0);
  let dryland = 0;

  for (let i = 0; i < n; i++) {
    const gx = i % res;
    const gz = (i - gx) / res;
    const x = gx * cell - size / 2;
    const z = gz * cell - size / 2;
    const h = heights[i];
    const above = h - gen.waterAt(x, z);
    if (above < 0) {
      // Underwater bed — darkened sand.
      c.copy(stops[0]).multiplyScalar(0.66);
      rgb.set([c.r, c.g, c.b], i * 3);
      continue;
    }
    // The step at a wall is not a slope.
    const left = heights[gx > 0 && !cuts.has((i - 1) * 2) ? i - 1 : i];
    const right = heights[gx < res - 1 && !cuts.has(i * 2) ? i + 1 : i];
    const near = heights[gz > 0 && !cuts.has((i - res) * 2 + 1) ? i - res : i];
    const far = heights[gz < res - 1 && !cuts.has(i * 2 + 1) ? i + res : i];
    const slope = Math.hypot(right - left, far - near) / (2 * cell);

    // Sand gives way to grass a step above the water, and grass to rock with height.
    // Those bands only mean something where the land was invented.
    const t = place
      ? 0.22
      : 0.24 * Math.min(1, above / 2.2) +
        0.759 * Math.min(1, above / Math.max(1, amp - gen.waterLevel));
    const seg = t * (stops.length - 1);
    const i0 = Math.floor(seg);
    c.copy(stops[i0]).lerp(stops[Math.min(stops.length - 1, i0 + 1)], seg - i0);

    // Broad moisture patches keep the grass from reading as one flat sheet.
    const damp = patches.fbm(x / 80, z / 80, 3);
    const fine = patches.noise2D(x / 9 + 40, z / 9);
    if (t < 0.6) {
      if (damp < 0.05) c.lerp(dry, Math.min(1, (0.05 - damp) * 1.6) * 0.34);
      else c.lerp(lush, Math.min(1, damp * 1.5) * 0.5);
    }
    // Steep faces read as rock. In a real place the grassy banks of a town are steep, too.
    const bare = Math.min(1, Math.max(0, (slope - (place ? 0.95 : 0.62)) * 2.2));
    open.add(wild.copy(c).lerp(rockTone, bare));
    dryland++;
    const paved = gen.paved?.[i] ?? 0;
    const sandy = gen.sand?.[i] ?? 0;
    c.lerp(beach, sandy);
    c.lerp(soil, paved);
    c.lerp(rockTone, bare);
    c.multiplyScalar(0.94 + fine * 0.07);
    // Damp sediment softens the transition from the river bed to dry vegetation.
    const bank = Math.max(0, 1 - above / 1.25);
    if (world.water.enabled && bank > 0) c.lerp(wetSoil, bank * 0.75);

    rgb.set([c.r, c.g, c.b], i * 3);
    rock[i] = bare;
    grass[i] =
      arid *
      (1 - paved) *
      Math.max(0, 1 - 2 * sandy) *
      Math.max(0, 1 - bare * 2) *
      Math.min(1, Math.max(0, (above - 0.35) / 0.7)) *
      Math.max(0, Math.min(1, (0.72 - t) * 4)) *
      Math.min(1, Math.max(0.12, 0.85 + damp * 0.9 + fine * 0.25));
  }
  open.multiplyScalar(1 / Math.max(1, dryland));
  const colors = { rgb, rock, grass, soil, slabs: !!local?.slabs, open };
  cache.set(gen, { key, colors });
  return colors;
}
