import type { Point } from '@/lib/polygon';
import { clamp } from '@/lib/utils';
import type { RoadJunction, RoadPolyline } from '@/types/world';
import { BANK, BRIDGE_FREEBOARD, CLIMB, waterSpans } from './bridges';
import type { Grid } from './cuts';
import { makeSampler } from './heightfield';
import { along, pastFloor, runsOf, scatter, tidyRuns, type Spot } from './near';

/** Room beside the carriageway for a curb and sidewalk. */
export const SIDEWALK_WIDTH = 1.7;
export const CURB_WIDTH = 0.18;
export const CURB_HEIGHT = 0.15;
/** How far a graded street blends back into the untouched ground. */
const SHOULDER = 7;
/** Where a street lies further than this above or below the land beside it, a wall takes the place of the slope. */
const WALL_FROM = 1.4;
/** Streets meet on open slopes: no wall starts this close to a junction. */
const JUNCTION_ROOM = 13;
/** Streets cross on a platform. Behind it, over this length, each goes back to its own slope. */
const PLATFORM = 16;
/** How much of the slope a platform takes away, in each of two passes. */
const LEVEL = 0.8;

/** Where the sidewalk of a street ends, measured from its centre. Walls and slopes start here. */
export const streetEdge = (street: { width: number; walk?: number }) =>
  street.width / 2 + CURB_WIDTH + (street.walk ?? SIDEWALK_WIDTH);

/** A path is only graded this close to a bridge it passes under. */
const UNDERPASS = 45;

/** Ground under water keeps its height while streets are graded, except right under a street. */
export const WET = 1;
/** The bed in front of a quay always does. */
export const BED = 2;

/**
 * Cuts every street into the terrain as one smooth profile, so pavement never
 * dips into the ground or floats above it. Streets that cross blend by
 * distance and keep nearly level there, whatever hill they climb.
 *
 * Deep-water spans are left alone: they become bridges, and raising the bed
 * would build a causeway under them. Returns how strongly each vertex belongs
 * to a street (0..1), so later steps can leave the roadway untouched.
 */
export function gradeRoads(
  { heights, res, size }: Grid,
  lines: RoadPolyline[],
  options: {
    waterAt: (x: number, z: number) => number;
    waterEnabled: boolean;
    junctions: RoadJunction[];
    locks: Uint8Array;
    /** Samples in and around buildings, which hold back the hill themselves. */
    built: Uint8Array;
  },
): Float32Array {
  const half = size / 2;
  const cell = size / (res - 1);
  const step = Math.min(3, cell * 0.6);
  const cover = new Float32Array(heights.length);
  const window = Math.max(3, Math.round(12 / step));
  const { locks, built, junctions } = options;
  const waterAt = options.waterEnabled ? options.waterAt : () => -Infinity;
  const floors = junctions.filter((j) => j.ring?.length > 2);
  const widest = floors.flatMap((j) => j.ring.map(([x, z]) => Math.hypot(x - j.x, z - j.z)));
  const floorsAt = scatter(floors, Math.max(1, ...widest));
  /** Where a street runs over the floors of junctions, in its order. */
  const crossingsOf = (spots: Spot[]) =>
    Array.from(new Set(spots.flatMap(({ x, z }) => floorsAt(x, z))))
      .flatMap((floor) =>
        runsOf(spots.map(({ x, z }) => pastFloor(floor.ring, x, z) < 0)).map(([from, to]) => ({
          floor,
          from,
          to,
        })),
      )
      .sort((a, b) => a.from - b.from);
  const streets = lines
    .filter((line) => line.deck === undefined && (!line.foot || line.dips))
    .map((line) => {
      const spots = along(line.pts, step);
      const s = [0];
      for (let i = 1; i < spots.length; i++)
        s.push(s[i - 1] + Math.hypot(spots[i].x - spots[i - 1].x, spots[i].z - spots[i - 1].z));
      return { line, spots, s, crossings: crossingsOf(spots), walls: [] as boolean[][] };
    })
    .filter(({ spots }) => spots.length > 1);

  /** Streets cross water level from bank to bank, and climb to the bridge where the bank is low. */
  const overWater = (own: Spot[], sampler: (x: number, z: number) => number) => {
    // A bridge often is a way of its own that starts on the slope of the bank.
    // What lies past the ends of a way tells how high the bank really is.
    const past = Math.ceil(BANK / step);
    const beyond = (spot: Spot, by: number) =>
      Array.from({ length: past }, (_, k) => ({
        ...spot,
        x: spot.x + spot.dx * by * step * (k + 1),
        z: spot.z + spot.dz * by * step * (k + 1),
      }));
    const spots = [...beyond(own[0], -1).reverse(), ...own, ...beyond(own[own.length - 1], 1)];
    const ground = spots.map(({ x, z }) => sampler(x, z));
    const out = ground.slice();
    const level = spots.map(({ x, z }) => waterAt(x, z));
    const wet = ground.map((h, k) => h < level[k] - 0.2);
    const mine = (k: number) => k >= past && k < past + own.length;
    for (const [a, b] of waterSpans(
      ground,
      wet,
      spots.map((_, k) => k * step),
    )) {
      const crosses = wet.some((on, k) => on && k > a && k < b && mine(k));
      const floor = crosses ? Math.max(...level.slice(a + 1, b)) + BRIDGE_FREEBOARD : -Infinity;
      const [from, to] = [ground[a] ?? ground[b], ground[b] ?? ground[a]].map((h) =>
        Math.max(h ?? floor, floor),
      );
      for (let k = a + 1; k < b; k++) out[k] = from + ((to - from) * (k - a)) / (b - a);
      for (const [start, by] of [
        [a, -1],
        [b, 1],
      ])
        for (let k = start; k >= 0 && k < out.length; k += by) {
          const ramp = floor - CLIMB * step * Math.abs(k - start);
          if (ramp <= out[k]) break;
          out[k] = ramp;
        }
    }
    return out.slice(past, past + own.length);
  };

  /** A moving average, twice. */
  const evenOut = (profile: number[]) => {
    for (let round = 0; round < 2; round++) {
      const prefix = [0];
      for (const h of profile) prefix.push(prefix[prefix.length - 1] + h);
      profile = profile.map((_, i) => {
        // Even on both sides, or the end of a street that climbs would rise.
        const around = Math.min(window, i, profile.length - 1 - i);
        return (prefix[i + around + 1] - prefix[i - around]) / (2 * around + 1);
      });
    }
    return profile;
  };

  for (let pass = 0; pass < 2; pass++) {
    const sampler = makeSampler(heights, res, size);
    const sum = new Float32Array(heights.length);
    const weight = new Float32Array(heights.length);
    const grounds = streets.map(({ spots }) => spots.map(({ x, z }) => sampler(x, z)));
    const smoothed = streets.map(({ spots }) => evenOut(overWater(spots, sampler)));
    // A platform lies at the mean level of the streets on it, but for those that come off a bridge.
    const platforms = new Map(floors.map((floor) => [floor, [0, 0]]));
    streets.forEach(({ line, spots, crossings }, n) => {
      for (const { floor, from, to } of crossings)
        for (let i = from; i <= to; i++) {
          if (grounds[n][i] < waterAt(spots[i].x, spots[i].z) + 0.4) continue;
          const share = line.width / (to - from + 1);
          const total = platforms.get(floor)!;
          total[0] += smoothed[n][i] * share;
          total[1] += share;
        }
    });
    streets.forEach((street, n) => {
      const { line, spots, s, crossings } = street;
      const { foot, dips = [] } = line;
      const ground = grounds[n];
      let profile = smoothed[n];
      crossings.forEach(({ floor, from, to }, c) => {
        const [total, share] = platforms.get(floor)!;
        if (!share) return;
        const level = total / share;
        // Two platforms close to each other share the way between them.
        const gaps = [
          s[from] - (s[crossings[c - 1]?.to] ?? -Infinity),
          (s[crossings[c + 1]?.from] ?? Infinity) - s[to],
        ];
        const [before, after] = gaps.map((gap) => clamp(gap, 0, PLATFORM));
        profile = profile.map((h, i) => {
          const away = i < from ? (s[from] - s[i]) / before : i > to ? (s[i] - s[to]) / after : 0;
          const t = away < 1 ? 1 - away : 0;
          return h + (level - h) * LEVEL * t * t * (3 - 2 * t);
        });
      });
      const fromDip = ({ x, z }: Spot, dip: number[]) => Math.hypot(x - dip[0], z - dip[1]);
      for (const dip of dips)
        profile = profile.map((h, i) =>
          Math.min(h, dip[2] + CLIMB * 1.3 * Math.max(0, fromDip(spots[i], dip) - 6)),
        );

      const edge = foot ? line.width / 2 + 0.3 : streetEdge(line);
      const flat = edge + cell * 0.45;
      const reach = flat + SHOULDER;
      // Right side, then left: seen before anything is moved.
      if (pass === 0)
        street.walls = [1, -1].map((side) =>
          tidyRuns(
            spots.map(({ x, z, dx, dz }, i) => {
              const [ox, oz] = [x - dz * side * (edge + 1), z + dx * side * (edge + 1)];
              if (Math.max(Math.abs(ox), Math.abs(oz)) > half) return false;
              const beside = sampler(ox, oz);
              const k = Math.round((oz + half) / cell) * res + Math.round((ox + half) / cell);
              return (
                !foot &&
                Math.abs(beside - profile[i]) > WALL_FROM &&
                beside > waterAt(ox, oz) &&
                !built[k] &&
                !junctions.some((j) => Math.hypot(j.x - x, j.z - z) < JUNCTION_ROOM)
              );
            }),
            Math.ceil(5 / step),
            Math.ceil(9 / step),
          ),
        );
      for (let i = 0; i < spots.length; i++) {
        const { x: cx, z: cz, dx, dz } = spots[i];
        const level = waterAt(cx, cz);
        if (ground[i] < level - 0.7) continue;
        if (foot && !dips.some((dip) => fromDip(spots[i], dip) < UNDERPASS)) continue;
        const target = Math.max(profile[i], level + 0.4);
        const x0 = Math.max(0, Math.floor((cx - reach + half) / cell));
        const x1 = Math.min(res - 1, Math.ceil((cx + reach + half) / cell));
        const z0 = Math.max(0, Math.floor((cz - reach + half) / cell));
        const z1 = Math.min(res - 1, Math.ceil((cz + reach + half) / cell));
        for (let z = z0; z <= z1; z++) {
          for (let x = x0; x <= x1; x++) {
            const ox = -half + x * cell - cx;
            const oz = -half + z * cell - cz;
            const d = Math.sqrt(ox * ox + oz * oz);
            if (d >= reach) continue;
            const k = z * res + x;
            if (locks[k] === BED || (locks[k] === WET && d > edge)) continue;
            if (d > edge && street.walls[oz * dx - ox * dz > 0 ? 0 : 1][i]) continue;
            const t = d <= flat ? 1 : 1 - (d - flat) / SHOULDER;
            const falloff = t * t * (3 - 2 * t);
            const w = falloff / (d * d + 1);
            sum[k] += w * target;
            weight[k] += w;
            if (falloff > cover[k]) cover[k] = falloff;
          }
        }
      }
    });
    for (let k = 0; k < heights.length; k++)
      if (weight[k] > 0) heights[k] += (sum[k] / weight[k] - heights[k]) * cover[k];
  }
  return cover;
}

/** Ground samples inside an outline or up to `reach` outside it, each with its distance from the wall. */
export function samplesAround(
  { res, size }: Grid,
  ring: Point[],
  reach: number,
): { k: number; distance: number }[] {
  const out: { k: number; distance: number }[] = [];
  const cell = size / (res - 1);
  const xs = ring.map((p) => p[0]);
  const zs = ring.map((p) => p[1]);
  const walls = ring.map(([ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    return { ax, az, ex: bx - ax, ez: bz - az, run: (bx - ax) ** 2 + (bz - az) ** 2 || 1 };
  });
  const from = (v: number) => clamp(Math.ceil((v - reach + size / 2) / cell), 0, res - 1);
  const to = (v: number) => clamp(Math.floor((v + reach + size / 2) / cell), 0, res - 1);
  const [x0, x1] = [from(Math.min(...xs)), to(Math.max(...xs))];
  const [z0, z1] = [from(Math.min(...zs)), to(Math.max(...zs))];
  for (let gz = z0; gz <= z1; gz++)
    for (let gx = x0; gx <= x1; gx++) {
      const x = gx * cell - size / 2;
      const z = gz * cell - size / 2;
      // Even-odd, and the closest wall, in one go: a city has a hundred thousand of these.
      let inside = false;
      let best = reach * reach;
      for (const { ax, az, ex, ez, run } of walls) {
        const px = x - ax;
        const pz = z - az;
        if (pz < 0 !== pz < ez && px < (ex * pz) / ez) inside = !inside;
        const t = Math.max(0, Math.min(1, (px * ex + pz * ez) / run));
        const d = (px - ex * t) ** 2 + (pz - ez * t) ** 2;
        if (d < best) best = d;
      }
      if (inside) out.push({ k: gz * res + gx, distance: 0 });
      else if (best < reach * reach) out.push({ k: gz * res + gx, distance: Math.sqrt(best) });
    }
  return out;
}

/** Ground around a building that slopes to meet it. */
export const YARD = 5;
/** Unevenness a building levels out. On steeper ground its walls reach further down instead. */
const LEVELLED = 1.2;

/** Levels the ground under each building in the shape of its outline. */
export function gradeLots(
  heights: Float32Array,
  lots: { near: { k: number; distance: number }[]; level: number }[],
  roadway: Float32Array,
  locks: Uint8Array,
) {
  const sum = new Float32Array(heights.length);
  const weight = new Float32Array(heights.length);
  const cover = new Float32Array(heights.length);
  for (const { near, level } of lots)
    for (const { k, distance } of near) {
      const t = Math.max(0, 1 - distance / YARD);
      const falloff = t * t * (3 - 2 * t);
      const off = heights[k] - level;
      sum[k] += falloff * (level + Math.sign(off) * Math.max(0, Math.abs(off) - LEVELLED));
      weight[k] += falloff;
      cover[k] = Math.max(cover[k], falloff);
    }
  // Never lift the pavement of the street next door.
  for (let k = 0; k < heights.length; k++)
    if (weight[k] > 0 && !locks[k])
      heights[k] += (sum[k] / weight[k] - heights[k]) * cover[k] * (1 - roadway[k]);
}
