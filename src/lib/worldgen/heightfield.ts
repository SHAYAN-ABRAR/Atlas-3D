import { SimplexNoise } from '@/lib/noise';
import { mulberry32 } from '@/lib/rng';
import { clamp, lerp } from '@/lib/utils';
import type { MapAnalysis, WorldState } from '@/types/world';

export interface HeightfieldResult {
  heights: Float32Array;
  waterLevel: number;
  waterAt: (x: number, z: number) => number;
  /** Ground past the world's edge. */
  apronAt: (x: number, z: number) => number;
  /** Metres above sea level at y = 0. */
  seaLevelOffset: number;
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Bilinear height sampler over the grid. x/z are world coords in [-size/2, size/2]. */
export function makeSampler(heights: Float32Array, res: number, size: number) {
  const half = size / 2;
  const scale = (res - 1) / size;
  return (x: number, z: number): number => {
    const gx = clamp((x + half) * scale, 0, res - 1.001);
    const gz = clamp((z + half) * scale, 0, res - 1.001);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const fx = gx - x0;
    const fz = gz - z0;
    const i = z0 * res + x0;
    const h00 = heights[i];
    const h10 = heights[i + 1];
    const h01 = heights[i + res];
    const h11 = heights[i + res + 1];
    return (
      h00 * (1 - fx) * (1 - fz) + h10 * fx * (1 - fz) + h01 * (1 - fx) * fz + h11 * fx * fz
    );
  };
}

/**
 * Raw terrain for a style, defined everywhere: u and v run -0.5..0.5 across
 * the world and keep going past its edge, where the horizon uses them.
 */
export function terrainFunction(world: WorldState): (u: number, v: number) => number {
  const { terrain } = world;
  const amp = Math.max(1, terrain.amplitude);
  const noise = new SimplexNoise(world.seed);
  const warp = new SimplexNoise(world.seed ^ 0x9e3779b9);
  const baseScale = 2.6 * terrain.frequency;
  const octaves = clamp(Math.round(terrain.octaves), 1, 8);

  return (u, v) => {
    const r = Math.sqrt(u * u + v * v) * 2; // 0 center, ~1.41 corner
    let h01 = 0; // normalized 0..1 before amplitude
    switch (terrain.style) {
      case 'flat':
        h01 = 0.3 + 0.08 * noise.fbm(u * baseScale, v * baseScale, 3);
        break;
      case 'plains':
        h01 = 0.32 + 0.16 * noise.fbm(u * baseScale, v * baseScale, octaves);
        break;
      case 'rolling': {
        const f = noise.fbm(u * baseScale, v * baseScale, octaves);
        h01 = 0.38 + 0.3 * f;
        break;
      }
      case 'mountains': {
        const wx = 0.7 * warp.fbm(u * 2 + 13.7, v * 2, 3);
        const wz = 0.7 * warp.fbm(u * 2, v * 2 + 41.3, 3);
        const ridge = noise.ridged((u + wx * 0.12) * baseScale, (v + wz * 0.12) * baseScale, octaves);
        const mask = 0.5 + 0.5 * noise.fbm(u * 1.4 + 7, v * 1.4 - 3, 3);
        h01 = 0.1 + Math.pow(ridge, 1.6) * (0.35 + 0.65 * mask);
        break;
      }
      case 'islands': {
        const f = 0.5 + 0.5 * noise.fbm(u * baseScale * 1.3, v * baseScale * 1.3, octaves);
        const falloff = smoothstep(1.15, 0.35, r);
        h01 = Math.pow(f, 1.3) * falloff;
        break;
      }
      case 'canyon': {
        const f = 0.5 + 0.5 * noise.fbm(u * baseScale, v * baseScale, octaves);
        const t = f * 3.2;
        const step = Math.floor(t);
        const frac = t - step;
        h01 = (step + smoothstep(0.55, 0.95, frac)) / 3.2;
        break;
      }
    }
    return h01 * amp;
  };
}

export function buildHeightfield(world: WorldState, res: number, size: number): HeightfieldResult {
  const amp = Math.max(1, world.terrain.amplitude);
  const raw = terrainFunction(world);
  const heights = new Float32Array(res * res);
  const waterLevel = amp * clamp(world.terrain.waterLevel, 0, 0.95);
  const analysis = world.map.enabled ? world.map.analysis : null;

  const guided = analysis ? followMap(raw, analysis, waterLevel, amp, size) : raw;

  for (let iz = 0; iz < res; iz++)
    for (let ix = 0; ix < res; ix++)
      heights[iz * res + ix] = guided(ix / (res - 1) - 0.5, iz / (res - 1) - 0.5);

  // Rivers are procedural flavor — an uploaded map dictates its own water.
  if (!analysis) {
    carveRivers(world, heights, res, size, waterLevel);
    if (world.city.enabled)
      fillPuddles(heights, res, size, waterLevel, (world.city.extent * size) / 2);
  }
  return {
    heights,
    waterLevel,
    waterAt: () => waterLevel,
    apronAt: (x, z) => guided(x / size, z / size),
    seaLevelOffset: 0,
  };
}

/**
 * How strongly some classes of a map show around a spot, 0..1, without the steps of its cells.
 * Past the map's edge its border carries on, more and more averaged along it: seas go on, rivers and islands end.
 */
export function maskOf(
  { cells, width, height }: MapAnalysis,
  shows: (cls: number) => boolean,
  rounds: number,
): (gx: number, gz: number) => number {
  let mask = Float32Array.from(cells, (c) => (shows(c) ? 1 : 0));
  for (let round = 0; round < rounds; round++) {
    const next = new Float32Array(mask.length);
    for (let z = 0; z < height; z++)
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++)
            sum += mask[clamp(z + dz, 0, height - 1) * width + clamp(x + dx, 0, width - 1)];
        next[z * width + x] = sum / 9;
      }
    mask = next;
  }
  const at = (gx: number, gz: number) => {
    const x = clamp(gx - 0.5, 0, width - 1.001);
    const z = clamp(gz - 0.5, 0, height - 1.001);
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const i = iz * width + ix;
    return (
      (mask[i] * (1 - fx) + mask[i + 1] * fx) * (1 - fz) +
      (mask[i + width] * (1 - fx) + mask[i + width + 1] * fx) * fz
    );
  };
  // The border as one line round the map, clockwise, so a corner sees what is on both its sides.
  const rim: number[] = [];
  for (let x = 0; x < width; x++) rim.push(mask[x]);
  for (let z = 0; z < height; z++) rim.push(mask[z * width + width - 1]);
  for (let x = width - 1; x >= 0; x--) rim.push(mask[(height - 1) * width + x]);
  for (let z = height - 1; z >= 0; z--) rim.push(mask[z * width]);
  const sums = [0];
  rim.forEach((m, i) => sums.push(sums[i] + m));
  const upTo = (t: number) => {
    const laps = Math.floor(t / rim.length);
    const rest = t - laps * rim.length;
    const i = Math.floor(rest);
    return laps * sums[rim.length] + sums[i] + (rest - i) * (rim[i] ?? 0);
  };
  return (gx, gz) => {
    const past = Math.max(-gx, gx - width, -gz, gz - height);
    if (past <= 0) return at(gx, gz);
    const [x, z] = [clamp(gx, 0, width), clamp(gz, 0, height)];
    const t =
      z === 0 ? x : x === width ? width + z : z === height ? 2 * width + height - x : rim.length - z;
    const by = 0.5 + Math.min(past * 0.4, width * 0.15);
    const share = (upTo(t + by) - upTo(t - by)) / (2 * by);
    // Shores stay as narrow out there, and a coast that reaches the map at its corner goes straight on.
    return clamp(share + Math.min(1, past / 10) * (3 * (share - 0.5) + 0.15), 0, 1);
  };
}

/**
 * Terrain under a map read from a picture: water lies where it is drawn, towns
 * stand on level ground, and the land comes down to its shores.
 */
function followMap(
  raw: (u: number, v: number) => number,
  analysis: MapAnalysis,
  waterLevel: number,
  amp: number,
  size: number,
) {
  const { width, height } = analysis;
  // Rounds of blurring that spread a mask over so many metres.
  const over = (metres: number) => Math.max(2, Math.round(((metres * width) / size) ** 2 / 2));
  const wet = maskOf(analysis, (c) => c === 1, 2);
  const shore = maskOf(analysis, (c) => c === 1, over(14));
  const town = maskOf(analysis, (c) => c === 3 || c === 4, over(12));
  const plateau = Math.max(waterLevel + amp * 0.06 + 1, amp * 0.34);
  return (u: number, v: number): number => {
    const gx = (u + 0.5) * width;
    const gz = (v + 0.5) * height;
    let h = lerp(raw(u, v), plateau, 0.8 * smoothstep(0.05, 0.4, town(gx, gz)));
    // Dry ground on the map never dips into a lake the map does not have.
    const low = waterLevel + 0.7;
    h = low + Math.max(0, h - low) * smoothstep(0.45, 0.02, shore(gx, gz));
    const depth = amp * 0.08 + 1.5;
    const water = wet(gx, gz);
    const bed = waterLevel - 0.7 - (depth - 0.7) * smoothstep(0.55, 1, water);
    return lerp(h, bed, smoothstep(0.36, 0.62, water));
  };
}

/** Nobody builds a quay round a puddle: hollows with less water than this, in m², are filled before a town goes up. */
const PUDDLE = 300;

function fillPuddles(
  heights: Float32Array,
  res: number,
  size: number,
  waterLevel: number,
  reach: number,
) {
  const cell = size / (res - 1);
  const beside = (k: number) => {
    const [x, z] = [k % res, Math.floor(k / res)];
    return [
      ...(x > 0 ? [k - 1] : []),
      ...(x < res - 1 ? [k + 1] : []),
      ...(z > 0 ? [k - res] : []),
      ...(z < res - 1 ? [k + res] : []),
    ];
  };
  const seen = new Uint8Array(heights.length);
  for (let start = 0; start < heights.length; start++) {
    if (seen[start] || heights[start] >= waterLevel) continue;
    let ring = [start];
    seen[start] = 1;
    let nearest = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const [x, z] = [ring[i] % res, Math.floor(ring[i] / res)].map((v) => v * cell - size / 2);
      nearest = Math.min(nearest, Math.hypot(x, z));
      for (const n of beside(ring[i]))
        if (!seen[n] && heights[n] < waterLevel) {
          seen[n] = 1;
          ring.push(n);
        }
    }
    if (ring.length * cell * cell > PUDDLE || nearest > reach) continue;
    // The filling runs out over the next few cells around it.
    const filled = new Set(ring);
    for (let fill = 1.7; fill > 0; fill -= 0.3) {
      for (const k of ring) heights[k] = Math.max(heights[k], waterLevel + fill);
      ring = ring.flatMap(beside).filter((k) => {
        if (filled.has(k) || heights[k] < waterLevel) return false;
        filled.add(k);
        return true;
      });
    }
  }
}

/** Walks downhill from high ground, carving smooth channels until reaching water. */
function carveRivers(
  world: WorldState,
  heights: Float32Array,
  res: number,
  size: number,
  waterLevel: number,
) {
  const count = clamp(Math.round(world.terrain.rivers), 0, 6);
  if (count === 0) return;
  const rng = mulberry32(world.seed ^ 0x51ed270b);
  const depth = Math.max(2, world.terrain.amplitude * 0.09);
  const radius = Math.max(2, Math.round(res * 0.014));

  for (let riverIdx = 0; riverIdx < count; riverIdx++) {
    // Start from a random high-ish sample.
    let best = -1;
    let bestH = -Infinity;
    for (let attempt = 0; attempt < 24; attempt++) {
      const i = Math.floor(rng() * heights.length);
      if (heights[i] > bestH) {
        bestH = heights[i];
        best = i;
      }
    }
    if (best < 0) continue;
    let x = best % res;
    let z = Math.floor(best / res);
    let dx = rng() * 2 - 1;
    let dz = rng() * 2 - 1;

    for (let step = 0; step < res * 2; step++) {
      const i = z * res + x;
      if (heights[i] <= waterLevel - 1) break;

      // Carve a soft channel around the current point.
      for (let oz = -radius; oz <= radius; oz++) {
        for (let ox = -radius; ox <= radius; ox++) {
          const cx = x + ox;
          const cz = z + oz;
          if (cx < 0 || cz < 0 || cx >= res || cz >= res) continue;
          const d = Math.sqrt(ox * ox + oz * oz) / radius;
          if (d > 1) continue;
          const ci = cz * res + cx;
          const dig = depth * (1 - d * d);
          heights[ci] = Math.min(heights[ci], Math.max(heights[ci] - dig, waterLevel - depth));
        }
      }

      // Steepest descent with momentum + jitter so rivers meander.
      let gx = 0;
      let gz = 0;
      const xm = Math.max(0, x - 1);
      const xp = Math.min(res - 1, x + 1);
      const zm = Math.max(0, z - 1);
      const zp = Math.min(res - 1, z + 1);
      gx = heights[z * res + xp] - heights[z * res + xm];
      gz = heights[zp * res + x] - heights[zm * res + x];
      const len = Math.hypot(gx, gz) || 1;
      dx = dx * 0.6 - (gx / len) * 0.4 + (rng() - 0.5) * 0.25;
      dz = dz * 0.6 - (gz / len) * 0.4 + (rng() - 0.5) * 0.25;
      const dlen = Math.hypot(dx, dz) || 1;
      x = Math.round(x + (dx / dlen) * 1.5);
      z = Math.round(z + (dz / dlen) * 1.5);
      if (x < 1 || z < 1 || x >= res - 1 || z >= res - 1) break;
    }
  }
}
