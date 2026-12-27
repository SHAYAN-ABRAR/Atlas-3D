/**
 * Rebuilds a real place at one unit per metre: elevation data becomes the
 * ground, mapped water bodies keep their own level, and every building stands
 * on its real footprint with its real height.
 */

import { BUILDING_STYLES } from '@/config/constants';
import { SimplexNoise } from '@/lib/noise';
import { insideRings, offsetRing, wound, type Point } from '@/lib/polygon';
import { mulberry32 } from '@/lib/rng';
import { clamp, hashString, lerp } from '@/lib/utils';
import type { BuildingInstance, MapAnalysis, RoadPolyline, WorldState } from '@/types/world';
import { CURB_WIDTH, SIDEWALK_WIDTH } from './grading';
import { maskOf, type HeightfieldResult } from './heightfield';
import { along, scatter } from './near';
import { dress, regionOf } from './regions';

type Sampler = (x: number, z: number) => number;

/** Lowest ground sits here, leaving room below it for river beds. */
const GROUND = 4;
/** The water level of a place without water. */
export const DRY = -1e4;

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

/** Shorter water than this many metres is level, whatever the ground around it does. */
const SHORTEST_RIVER = 150;

/** Water level per grid cell, spread a few cells past the bank; DRY elsewhere. */
function waterLevels(
  cells: number[],
  width: number,
  height: number,
  ground: (gx: number, gz: number) => number,
  steepRange: number,
  cellSize: number,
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
    const [xs, zs] = [body.map((i) => i % width), body.map((i) => Math.floor(i / width))];
    const reach = (list: number[]) =>
      (list.reduce((a, b) => Math.max(a, b)) - list.reduce((a, b) => Math.min(a, b))) * cellSize;
    if (q(0.85) - q(0.15) < steepRange || Math.max(reach(xs), reach(zs)) < SHORTEST_RIVER) {
      // A pond, lake, canal or flat river: one level.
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

  const levels = waterLevels(cells, width, height, ground, 5 * stretch, size / width);
  // Blurring the water mask turns stair-stepped cells into a smooth bank.
  const wetness = maskOf(analysis, (c) => c === 1, 2);
  // Water that carries on past a border closes round the islands on it, at the level it has beside them.
  const atBorder = levels.slice();
  for (const [first, step, length] of [
    [0, 1, width],
    [width * (height - 1), 1, width],
    [0, width, height],
    [width - 1, width, height],
  ]) {
    const line = Array.from({ length }, (_, i) => first + i * step);
    const wet = line.flatMap((k, i) => (levels[k] === DRY ? [] : [i]));
    if (wet.length)
      line.forEach((k, i) => {
        const nearest = wet.reduce((a, b) => (Math.abs(b - i) < Math.abs(a - i) ? b : a));
        atBorder[k] = levels[line[nearest]];
      });
  }
  const waterAt: Sampler = (x, z) => {
    const gx = (x / size + 0.5) * width;
    const gz = (z / size + 0.5) * height;
    const cell = clamp(Math.floor(gz), 0, height - 1) * width + clamp(Math.floor(gx), 0, width - 1);
    if (Math.max(Math.abs(x), Math.abs(z)) <= size / 2) return levels[cell];
    return wetness(gx, gz) > 0.2 ? atBorder[cell] : DRY;
  };

  const detail = new SimplexNoise(world.seed ^ 0x3c6ef372);
  // Past the data's edge the last known ground carries on, more and more
  // averaged along the border: hills level out, and a river comes to its end.
  const beyond = (gx: number, gz: number, past: number) => {
    const alongZ = Math.abs(gx / width - 0.5) > Math.abs(gz / height - 0.5);
    let sum = 0;
    for (let i = -4; i <= 4; i++) {
      const by = i * past * 0.1;
      sum += ground(
        clamp(gx + (alongZ ? 0 : by * width), 0, width),
        clamp(gz + (alongZ ? by * height : 0), 0, height),
      );
    }
    return sum / 9;
  };
  const heightAt: Sampler = (x, z) => {
    const gx = (x / size + 0.5) * width;
    const gz = (z / size + 0.5) * height;
    const past = Math.max(Math.abs(x), Math.abs(z)) / size - 0.5;
    let h = past > 0 ? beyond(gx, gz, past) : ground(gx, gz);
    h += 0.3 * detail.fbm(x / 60, z / 60, 3);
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
    apronAt: heightAt,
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

/** The walls of a building in world units: each runs from its corner to the next, left to right seen from outside. */
export function outlineOf(b: BuildingInstance): Point[] {
  if (b.ring) return b.ring;
  const c = Math.cos(b.rotation);
  const s = Math.sin(b.rotation);
  return [
    [-1, 1],
    [1, 1],
    [1, -1],
    [-1, -1],
  ].map(([sx, sz]): Point => {
    const lx = (sx * b.w) / 2;
    const lz = (sz * b.d) / 2;
    return [b.x + c * lx + s * lz, b.z - s * lx + c * lz];
  });
}

/** Distance at which mapped heights say something about a building nobody measured. */
const NEIGHBORHOOD = 90;

export function placeBuildings(
  world: WorldState,
  analysis: MapAnalysis,
  sampler: Sampler,
  size: number,
): BuildingInstance[] {
  const style = BUILDING_STYLES[world.city.style];
  // Modern is what a place starts with: its buildings then look the way they really do.
  const region = world.city.style === 'modern' && analysis.geo ? regionOf(analysis.geo) : null;
  const toWorld = (flat: number[]): Point[] => {
    const out: Point[] = [];
    for (let i = 0; i + 1 < flat.length; i += 2)
      out.push([
        (flat[i] / analysis.width - 0.5) * size,
        (flat[i + 1] / analysis.height - 0.5) * size,
      ]);
    return out;
  };
  const sites = (analysis.footprints ?? []).flatMap((footprint) => {
    if (footprint.ring.length < 6) return [];
    const ring = wound(toWorld(footprint.ring));
    const box = orientedBox(ring);
    if (box.w < 1.5 || box.d < 1.5) return [];
    return [{ footprint, ring, box, area: box.w * box.d * box.fill }];
  });
  // Buildings are about as tall as others of their size around the corner.
  const measured = new Map<string, { x: number; z: number; area: number; floors: number }[]>();
  const block = (v: number) => Math.floor(v / NEIGHBORHOOD);
  for (const { footprint, box, area } of sites) {
    if (footprint.h === undefined || footprint.base) continue;
    const key = `${block(box.x)},${block(box.z)}`;
    const entry = { x: box.x, z: box.z, area, floors: footprint.h / style.floorHeight };
    measured.set(key, [...(measured.get(key) ?? []), entry]);
  }
  const usualFloors = (x: number, z: number, area: number): number | null => {
    let sum = 0;
    let weight = 0;
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++)
        for (const m of measured.get(`${block(x) + dx},${block(z) + dz}`) ?? []) {
          const far = Math.hypot(m.x - x, m.z - z) / (NEIGHBORHOOD / 2);
          const w = Math.exp(-far * far - Math.abs(Math.log(m.area / area)) * 1.5);
          sum += m.floors * w;
          weight += w;
        }
    return weight > 0.25 ? sum / weight : null;
  };

  const quarter = new SimplexNoise(world.seed ^ 0x1f83d9ab);
  const buildings: BuildingInstance[] = [];
  for (const { footprint, ring, box, area } of sites) {
    // Seeded by position, so a building keeps its look when others change.
    const seed = footprint.of ?? `${footprint.ring[0]},${footprint.ring[1]}`;
    const rng = mulberry32(world.seed ^ hashString(`${seed}`));
    const colorIndex = Math.floor(rng() * style.walls.length);
    const luck = rng();
    const around = footprint.h === undefined ? usualFloors(box.x, box.z, area) : null;
    // Where nothing is measured, small buildings are low and neighbors about alike.
    const tallest = Math.min(area / 22, world.city.maxFloors * 0.6);
    const grand = 0.35 * luck + 0.65 * (0.5 + quarter.noise2D(box.x / 110, box.z / 110) / 2);
    const floors = clamp(
      Math.round(around === null ? 1 + Math.pow(grand, 1.3) * tallest : around * (0.75 + luck / 2)),
      1,
      world.city.maxFloors,
    );
    const plain = box.fill > 0.93 && ring.length <= 8 && !footprint.holes;
    const base = footprint.base ?? 0;
    const { h, look } = region
      ? dress(footprint, { area, short: Math.min(box.w, box.d), plain, floors }, region, rng)
      : {
          h: Math.max(
            2.4,
            footprint.h === undefined ? floors * style.floorHeight : footprint.h - base,
          ),
          look: undefined,
        };
    let low = Infinity;
    let sum = 0;
    for (const [x, z] of ring) {
      const y = sampler(x, z);
      low = Math.min(low, y);
      sum += y;
    }
    buildings.push({
      x: box.x,
      z: box.z,
      w: box.w,
      d: box.d,
      h,
      rotation: box.rotation,
      y: sum / ring.length,
      footing: low,
      colorIndex,
      hasRoof: !!footprint.roof && footprint.roof !== 'flat' && plain,
      ...(plain ? {} : { ring, holes: footprint.holes?.map((hole) => wound(toWorld(hole), true)) }),
      ...(base ? { base } : {}),
      ...(look ? { look } : {}),
    });
  }
  carryParts(buildings);
  return buildings;
}

/** A gap up to this wide between a part and the roof below it is a slip of the mapper. */
const SLIP = 6;

/**
 * Mapped parts of a building may start high up. Where nothing carries them,
 * neither from below nor from the side, they reach down to the next roof. So
 * they do where most of their floor hangs close above a roof. An arch over a
 * street stays open.
 */
function carryParts(buildings: BuildingInstance[]) {
  const near = scatter(buildings, 60);
  const bases = buildings.map((b) => {
    const { base } = b;
    if (!base) return base;
    const ring = outlineOf(b);
    const others = near(b.x, b.z)
      .filter((o) => o !== b)
      .map((o) => ({
        from: o.base ?? 0,
        top: (o.base ?? 0) + o.h,
        around: [offsetRing(outlineOf(o), -0.8)],
      }));
    const tops = others
      .filter(({ around }) => [[b.x, b.z], ...ring].some(([x, z]) => insideRings(x, z, around)))
      .map(({ top }) => top);
    if (!tops.some((top) => top > base - 0.05)) return Math.max(0, ...tops);
    const roofs = spotsIn(ring).map(([x, z]) =>
      Math.max(
        0,
        ...others
          .filter(({ from, around }) => from < base && insideRings(x, z, around))
          .map(({ top }) => top),
      ),
    );
    const short = roofs.filter((top) => top && top < base - 0.05 && top > base - SLIP);
    return short.length > roofs.length / 2 ? Math.min(...short) : base;
  });
  buildings.forEach((b, i) => {
    b.h += (b.base ?? 0) - (bases[i] ?? 0);
    b.base = bases[i];
  });
}

/** Spots spread evenly over the floor of a building. */
function spotsIn(ring: Point[]): Point[] {
  const [xs, zs] = [0, 1].map((k) => ring.map((p) => p[k]));
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
  return steps
    .flatMap((u) => steps.map((v): Point => [lerp(x0, x1, u), lerp(z0, z1, v)]))
    .filter(([x, z]) => insideRings(x, z, [ring]));
}

/** A wall this close to the edge of a street stands along it. */
const STREETSIDE = 7;

/** Towers and bays mapped as buildings of their own: too narrow for a door, too high for a kiosk. */
const isTurret = (b: BuildingInstance) => Math.min(b.w, b.d) < 3.5 && b.h > 8;

/** Finds the walls of each building that look onto a street, and the closest one: that is where its door goes. */
export function faceStreets(buildings: BuildingInstance[], streets: RoadPolyline[]) {
  const near = scatter(
    streets
      .filter((street) => street.deck === undefined)
      .flatMap(({ pts, foot, width }) =>
        along(pts, 5).map((spot) => ({ ...spot, penalty: foot ? 6 : 0, half: width / 2 })),
      ),
    30,
  );
  for (const b of buildings) {
    if (b.base) continue;
    b.fronts = [];
    if (isTurret(b)) continue;
    const walls = outlineOf(b);
    const fronts = new Set<number>();
    let best = Infinity;
    walls.forEach(([ax, az], i) => {
      const [bx, bz] = walls[(i + 1) % walls.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 2) return;
      const [mx, mz] = [(ax + bx) / 2, (az + bz) / 2];
      for (const p of near(mx, mz)) {
        // Only what lies in front of the wall counts.
        if ((p.x - mx) * (az - bz) + (p.z - mz) * (bx - ax) <= 0) continue;
        const d = Math.hypot(p.x - mx, p.z - mz);
        if (d - p.half < STREETSIDE) fronts.add(i);
        if (d + p.penalty >= best) continue;
        best = d + p.penalty;
        b.front = i;
      }
    });
    if (b.front !== undefined) fronts.add(b.front);
    b.fronts = Array.from(fronts);
  }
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
    const corners = outlineOf(b);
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
