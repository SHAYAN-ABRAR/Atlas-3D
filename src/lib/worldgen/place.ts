/**
 * Rebuilds a real place at one unit per metre: elevation data becomes the
 * ground, mapped water bodies keep their own level, and every building stands
 * on its real footprint with its real height.
 */

import { BUILDING_STYLES } from '@/config/constants';
import { SimplexNoise } from '@/lib/noise';
import { mulberry32 } from '@/lib/rng';
import { clamp, hashString, lerp } from '@/lib/utils';
import type { BuildingInstance, MapAnalysis, RoadPolyline, WorldState } from '@/types/world';
import { CURB_WIDTH, SIDEWALK_WIDTH } from './grading';
import type { HeightfieldResult } from './heightfield';

type Point = [number, number];
type Sampler = (x: number, z: number) => number;

/** Lowest ground sits here, leaving room below it for river beds. */
const GROUND = 4;
const DRY = -1e4;

const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/* ------------------------------------------------------------------ */
/* Ground and water                                                    */
/* ------------------------------------------------------------------ */

/** Catmull-Rom sampling keeps 15 m elevation posts from showing as facets. */
function bicubic(values: ArrayLike<number>, width: number, height: number, x: number, y: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const spline = (a: number, b: number, c: number, d: number, t: number) =>
    b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  const at = (cx: number, cy: number) =>
    values[clamp(cy, 0, height - 1) * width + clamp(cx, 0, width - 1)];
  const row = (cy: number) =>
    spline(at(ix - 1, cy), at(ix, cy), at(ix + 1, cy), at(ix + 2, cy), x - ix);
  return spline(row(iy - 1), row(iy), row(iy + 1), row(iy + 2), y - iy);
}

/** Water level per grid cell, spread a few cells past the bank; DRY elsewhere. */
function waterLevels(
  cells: number[],
  width: number,
  height: number,
  ground: (gx: number, gz: number) => number,
  steepRange: number,
): Float32Array {
  const level = new Float32Array(width * height).fill(DRY);
  const seen = new Uint8Array(width * height);
  const neighbors = (i: number) => {
    const x = i % width;
    const out: number[] = [];
    if (x > 0) out.push(i - 1);
    if (x < width - 1) out.push(i + 1);
    if (i >= width) out.push(i - width);
    if (i < width * (height - 1)) out.push(i + width);
    return out;
  };
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] !== 1 || seen[start]) continue;
    const body = [start];
    seen[start] = 1;
    for (let head = 0; head < body.length; head++)
      for (const n of neighbors(body[head]))
        if (cells[n] === 1 && !seen[n]) {
          seen[n] = 1;
          body.push(n);
        }
    const heights = body.map((i) => ground((i % width) + 0.5, Math.floor(i / width) + 0.5));
    const sorted = heights.slice().sort((a, b) => a - b);
    const q = (t: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * t))];
    if (q(0.85) - q(0.15) < steepRange) {
      // A lake, canal or flat river: one level.
      for (const i of body) level[i] = q(0.25) - 0.6;
      continue;
    }
    // A river that falls across the map: follow the valley, smoothed.
    body.forEach((i, k) => (level[i] = heights[k]));
    const members = new Set(body);
    for (let round = 0; round < 24; round++)
      for (const i of body) {
        let sum = level[i];
        let n = 1;
        for (const j of neighbors(i))
          if (members.has(j)) {
            sum += level[j];
            n++;
          }
        level[i] = sum / n;
      }
    for (const i of body) level[i] -= 0.8;
  }
  // Spread past the bank so the shoreline is where ground meets water.
  for (let ring = 0; ring < 3; ring++) {
    const previous = level.slice();
    for (let i = 0; i < level.length; i++) {
      if (previous[i] !== DRY) continue;
      let best = DRY;
      for (const n of neighbors(i)) best = Math.max(best, previous[n]);
      level[i] = best;
    }
  }
  return level;
}

export function buildPlaceHeightfield(
  world: WorldState,
  analysis: MapAnalysis,
  res: number,
  size: number,
): HeightfieldResult {
  const { width, height, cells, elevation } = analysis;
  const stretch = clamp(world.map.exaggeration ?? 1, 0.2, 5);
  let lowest = 0;
  if (elevation) {
    lowest = Infinity;
    for (const v of elevation.values) lowest = Math.min(lowest, v);
  }
  // Grid coordinates (0..width) to world height.
  const ground = (gx: number, gz: number) => {
    if (!elevation) return GROUND;
    const v = bicubic(
      elevation.values,
      elevation.width,
      elevation.height,
      (gx / width) * (elevation.width - 1),
      (gz / height) * (elevation.height - 1),
    );
    return GROUND + (v - lowest) * stretch;
  };

  const levels = waterLevels(cells, width, height, ground, 5 * stretch);
  const waterAt: Sampler = (x, z) => {
    const gx = clamp(Math.floor((x / size + 0.5) * width), 0, width - 1);
    const gz = clamp(Math.floor((z / size + 0.5) * height), 0, height - 1);
    return levels[gz * width + gx];
  };

  // Blurring the water mask turns stair-stepped cells into a smooth bank.
  let mask = Float32Array.from(cells, (c) => (c === 1 ? 1 : 0));
  for (let pass = 0; pass < 2; pass++) {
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
  const wetness = (gx: number, gz: number) => {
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

  const detail = new SimplexNoise(world.seed ^ 0x3c6ef372);
  const heightAt: Sampler = (x, z) => {
    const gx = clamp(x / size + 0.5, 0, 1) * width;
    const gz = clamp(z / size + 0.5, 0, 1) * height;
    let h = ground(gx, gz) + 0.3 * detail.fbm(x / 60, z / 60, 3);
    const level = waterAt(x, z);
    if (level !== DRY) {
      const wet = wetness(gx, gz);
      const bank = Math.max(h, level + 0.5);
      const bed = level - 0.7 - 2.6 * smooth(0.55, 1, wet);
      h = lerp(bank, bed, smooth(0.36, 0.62, wet));
    }
    return h;
  };

  const heights = new Float32Array(res * res);
  for (let iz = 0; iz < res; iz++)
    for (let ix = 0; ix < res; ix++)
      heights[iz * res + ix] = heightAt(
        (ix / (res - 1) - 0.5) * size,
        (iz / (res - 1) - 0.5) * size,
      );

  let waterLevel = DRY;
  let surface = 0;
  let wetCells = 0;
  for (let i = 0; i < cells.length; i++)
    if (cells[i] === 1) {
      surface += levels[i];
      wetCells++;
    }
  if (wetCells) waterLevel = surface / wetCells;
  return {
    heights,
    waterLevel,
    waterAt,
    // Past the data's edge the last known ground simply carries on.
    apronAt: (x, z) => heightAt(clamp(x, -size / 2, size / 2), clamp(z, -size / 2, size / 2)),
    seaLevelOffset: elevation ? lowest - GROUND / stretch : 0,
  };
}

/* ------------------------------------------------------------------ */
/* Buildings                                                           */
/* ------------------------------------------------------------------ */

/** Tightest rectangle around an outline. Its x axis follows the best-fitting wall. */
export function orientedBox(ring: Point[]): {
  x: number;
  z: number;
  w: number;
  d: number;
  rotation: number;
  /** Outline area over rectangle area: 1 means the outline is a rectangle. */
  fill: number;
} {
  let best = { area: Infinity, x: 0, z: 0, w: 0, d: 0, rotation: 0 };
  let doubled = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    doubled += ax * bz - bx * az;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.5) continue;
    const ux = (bx - ax) / len;
    const uz = (bz - az) / len;
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const [px, pz] of ring) {
      const u = px * ux + pz * uz;
      const v = -px * uz + pz * ux;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area >= best.area - 1e-6) continue;
    const u = (u0 + u1) / 2;
    const v = (v0 + v1) / 2;
    best = {
      area,
      x: u * ux - v * uz,
      z: u * uz + v * ux,
      w: u1 - u0,
      d: v1 - v0,
      rotation: Math.atan2(-uz, ux),
    };
  }
  return { ...best, fill: best.area > 0 ? Math.abs(doubled / 2) / best.area : 0 };
}

export function placeBuildings(
  world: WorldState,
  analysis: MapAnalysis,
  sampler: Sampler,
  size: number,
): BuildingInstance[] {
  const style = BUILDING_STYLES[world.city.style];
  const toWorld = (flat: number[]): Point[] => {
    const out: Point[] = [];
    for (let i = 0; i + 1 < flat.length; i += 2)
      out.push([
        (flat[i] / analysis.width - 0.5) * size,
        (flat[i + 1] / analysis.height - 0.5) * size,
      ]);
    return out;
  };
  const buildings: BuildingInstance[] = [];
  for (const footprint of analysis.footprints ?? []) {
    const ring = toWorld(footprint.ring);
    if (ring.length < 3) continue;
    const box = orientedBox(ring);
    if (box.w < 1.5 || box.d < 1.5) continue;
    // Seeded by position, so a building keeps its look when others change.
    const rng = mulberry32(world.seed ^ hashString(`${footprint.ring[0]},${footprint.ring[1]}`));
    const colorIndex = Math.floor(rng() * style.walls.length);
    let h = footprint.h;
    if (h === undefined) {
      const area = box.w * box.d * box.fill;
      const tallest = area < 45 ? 2 : area < 110 ? 5 : world.city.maxFloors * 0.6;
      const floors = clamp(Math.round(1 + Math.pow(rng(), 1.3) * tallest), 1, world.city.maxFloors);
      h = floors * style.floorHeight + (footprint.base ?? 0);
    }
    let low = Infinity;
    let sum = 0;
    for (const [x, z] of ring) {
      const y = sampler(x, z);
      low = Math.min(low, y);
      sum += y;
    }
    const plain = box.fill > 0.93 && ring.length <= 8 && !footprint.holes;
    buildings.push({
      x: box.x,
      z: box.z,
      w: box.w,
      d: box.d,
      h: Math.max(2.4, h - (footprint.base ?? 0)),
      rotation: box.rotation,
      y: sum / ring.length,
      footing: low,
      colorIndex,
      hasRoof: footprint.roof ? footprint.roof === 'pyramid' && plain : false,
      ...(plain ? {} : { ring, holes: footprint.holes?.map(toWorld) }),
      ...(footprint.base ? { base: footprint.base } : {}),
    });
  }
  return buildings;
}

/* ------------------------------------------------------------------ */
/* Streets                                                             */
/* ------------------------------------------------------------------ */

/**
 * Street centerlines in world units. Maps rarely record widths, so a street
 * squeezed between buildings narrows to the gap that is really there, and
 * gets a sidewalk only where one fits.
 */
export function placeStreets(
  world: WorldState,
  analysis: MapAnalysis,
  buildings: BuildingInstance[],
  size: number,
): RoadPolyline[] {
  const CELL = 14;
  const walls = new Map<string, [Point, Point][]>();
  for (const b of buildings) {
    if (b.base) continue;
    const corners: Point[] =
      b.ring ??
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([sx, sz]): Point => {
        const lx = (sx * b.w) / 2;
        const lz = (sz * b.d) / 2;
        const c = Math.cos(b.rotation);
        const s = Math.sin(b.rotation);
        return [b.x + c * lx + s * lz, b.z - s * lx + c * lz];
      });
    corners.forEach((a, i) => {
      const c = corners[(i + 1) % corners.length];
      const steps = Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / CELL) || 1;
      const keys = new Set<string>();
      for (let s = 0; s <= steps; s++)
        keys.add(
          `${Math.floor(lerp(a[0], c[0], s / steps) / CELL)},${Math.floor(lerp(a[1], c[1], s / steps) / CELL)}`,
        );
      keys.forEach((key) => {
        const bucket = walls.get(key);
        if (bucket) bucket.push([a, c]);
        else walls.set(key, [[a, c]]);
      });
    });
  }
  const clearance = (x: number, z: number): number => {
    let best = CELL;
    const gx = Math.floor(x / CELL);
    const gz = Math.floor(z / CELL);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++)
        for (const [a, b] of walls.get(`${gx + dx},${gz + dz}`) ?? []) {
          const ex = b[0] - a[0];
          const ez = b[1] - a[1];
          const t = clamp(((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez || 1), 0, 1);
          best = Math.min(best, Math.hypot(x - a[0] - ex * t, z - a[1] - ez * t));
        }
    return best;
  };

  const walkway = CURB_WIDTH + SIDEWALK_WIDTH;
  return (analysis.roadPaths ?? []).map((path) => {
    const pts = path.pts.map(([x, z]): Point => [
      (x / analysis.width - 0.5) * size,
      (z / analysis.height - 0.5) * size,
    ]);
    let width = (path.m ?? 6.2) * world.roads.widthScale;
    let walk = 0;
    if (!path.foot && !path.deck) {
      const gaps: number[] = [];
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1];
        const [bx, bz] = pts[i];
        const steps = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 7));
        for (let s = 0; s < steps; s++)
          gaps.push(clearance(lerp(ax, bx, (s + 0.5) / steps), lerp(az, bz, (s + 0.5) / steps)));
      }
      gaps.sort((a, b) => a - b);
      const gap = gaps[Math.floor(gaps.length * 0.2)] ?? CELL;
      width = Math.max(2.4, Math.min(width, gap * 2 - 0.4));
      // Service lanes and motorways have no sidewalk of their own.
      if (width > 4.6 && width < 17 && gap - width / 2 >= walkway) walk = SIDEWALK_WIDTH;
    }
    return {
      pts,
      width,
      walk,
      ...(path.lanes ? { lanes: path.lanes } : {}),
      ...(path.oneway ? { oneway: true } : {}),
      ...(path.deck ? { deck: path.deck } : {}),
      ...(path.foot ? { foot: true } : {}),
    };
  });
}
