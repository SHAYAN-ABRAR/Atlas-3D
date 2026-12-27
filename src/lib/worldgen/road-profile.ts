import { clamp } from '@/lib/utils';
import type { GeneratedWorld, RoadJunction, RoadPolyline } from '@/types/world';
import {
  BRIDGE_FREEBOARD,
  PATH_CLIMB,
  climbOf,
  levelsOverWater,
  straightenWaterSpans,
} from './bridges';
import { cutGround, type StepPoint } from './cuts';
import { CURB_HEIGHT, CURB_WIDTH, SIDEWALK_WIDTH, streetEdge } from './grading';
import { along, lengthOf, pastFloor, runsOf, scatter, soften, tidyRuns } from './near';
import { roundRoadBends } from './road-network';

/** Bridges over water arch a little: height in the middle per metre of span, and at most. */
const CAMBER = 0.02;
const HIGHEST_CAMBER = 1.1;
/** A path that ends this close to a bridge joins it. */
const JOINS = 5;
/** An offset or seam that nothing limits. */
export const FREE = 1e3;
/** A curb with a strip behind it needs at least this much room. */
const CURB_ROOM = 0.6;
/** Streets share a seam unless one runs this much higher. */
const SAME_LEVEL = 0.8;
/** Decks with a smaller gap between them are one bridge: two streets, a street and a path. */
const DECK_GAP = 0.8;
const PATH_GAP = 5;
/** A sidewalk shorter than this between two gaps is left out. */
const SHORTEST_WALK = 4.5;

/**
 * The finished surface of one street: a level cross-section at every sample
 * along its rounded centerline. Pavement, curbs, markings, cars and people all
 * read the same profile, so nothing can drift apart.
 */
export interface RoadProfile {
  width: number;
  lanes: number;
  oneway: boolean;
  foot: boolean;
  /** Sidewalk width on each side; undefined leaves it to the world's setting. */
  walk?: number;
  n: number;
  x: Float32Array;
  z: Float32Array;
  /** Pavement height. */
  y: Float32Array;
  ground: Float32Array;
  /** Offset to the right-hand side per unit of width, stretched through bends. */
  nx: Float32Array;
  nz: Float32Array;
  /** Furthest usable offset on each side before the inside of a bend folds over. */
  limitRight: Float32Array;
  limitLeft: Float32Array;
  /** Distance travelled along the centerline. */
  s: Float32Array;
  length: number;
  /** Offset at which the land of a street beside this one begins, right side first, and the height there. */
  seam: [Float32Array, Float32Array];
  seamLevel: [Float32Array, Float32Array];
  /** Ground behind a wall beside the street, right side first; NaN where there is no wall. */
  walls?: [Float32Array, Float32Array];
}

/**
 * Room for a curb and sidewalk between the carriageway and what lies beside
 * it: `wanted`, less beside another street, more on a bridge they share.
 */
export function roomBeside(road: RoadProfile, i: number, side: number, wanted: number): number {
  const seam = road.seam[side > 0 ? 0 : 1][i];
  const limit = (side > 0 ? road.limitRight : road.limitLeft)[i];
  const room = Math.min(seam < FREE ? seam - road.width / 2 : wanted, limit - road.width / 2);
  return room < Math.min(CURB_ROOM, wanted) ? 0 : room;
}

/** Whether a street leaves the ground here, as a bridge or on a ramp. */
export const raised = (road: RoadProfile, i: number) => road.y[i] - road.ground[i] > 0.42;

/** A point beside a street, `offset` from its centre towards `side`: 1 is right, -1 left. */
export function besideStreet(
  road: RoadProfile,
  i: number,
  offset: number,
  side: number,
): [number, number] {
  const o = Math.min(offset, (side > 0 ? road.limitRight : road.limitLeft)[i]) * side;
  return [road.x[i] + road.nx[i] * o, road.z[i] + road.nz[i] * o];
}

/** The curved edge between two neighboring arms of a junction. */
export interface RoadCorner {
  junction: number;
  /** Ribbon ends it runs between. `side` is 1 for a ribbon's right edge, -1 for its left. */
  from: { ribbon: number; head: boolean; side: 1 | -1 };
  to: { ribbon: number; head: boolean; side: 1 | -1 };
  /** The edge bows away from the junction, past the straight line between the arms. */
  outward: boolean;
  /** Room for a sidewalk where it starts and where it ends. */
  room: [number, number];
  /** Points along the corner at a distance outside the pavement edge. */
  curve: (offset: number) => [number, number][];
}

export interface RoadSurface {
  profiles: RoadProfile[];
  corners: RoadCorner[];
  /** Height of a junction's paved floor at a point; level with each street where that street ends. */
  junctionAt: (junction: number, x: number, z: number) => number;
}

/** Lanes a carriageway has room for, always even unless it is one-way. */
export function laneCount(width: number, mapped?: number, oneway?: boolean): number {
  const room = Math.max(1, Math.round(width / 3.3));
  const lanes = Math.min(mapped ?? room, Math.max(1, Math.floor(width / 2.5)));
  if (oneway) return lanes;
  return lanes < 2 ? 1 : lanes - (lanes % 2);
}

const surfaces = new WeakMap<GeneratedWorld, Map<boolean, RoadSurface>>();

export function roadSurface(gen: GeneratedWorld, waterEnabled: boolean): RoadSurface {
  let byWater = surfaces.get(gen);
  if (!byWater) surfaces.set(gen, (byWater = new Map()));
  let surface = byWater.get(waterEnabled);
  if (!surface) byWater.set(waterEnabled, (surface = buildSurface(gen, waterEnabled)));
  return surface;
}

function buildSurface(gen: GeneratedWorld, waterEnabled: boolean): RoadSurface {
  const step = gen.geo ? 2.5 : 1.5;
  const floorAt = (x: number, z: number) =>
    waterEnabled ? gen.waterAt(x, z) + BRIDGE_FREEBOARD : -Infinity;

  // Older cached worlds may predate polylines — degrade to per-segment strips.
  const polys: RoadPolyline[] =
    gen.roadPolylines ??
    gen.roads.map((seg) => ({
      pts: [
        [seg.ax, seg.az],
        [seg.bx, seg.bz],
      ] as [number, number][],
      width: seg.width,
    }));

  // A junction is only up in the air when everything meeting there is, and no
  // higher than the ramps down from it are long.
  const junctionLift = (gen.junctions ?? []).map((j) => {
    const decks = (j.arms ?? []).map((arm) => polys[arm.ribbon]?.deck ?? 0);
    return decks.length ? Math.min(...decks) : 0;
  });
  const endsAt = polys.map((): [number?, number?] => []);
  (gen.junctions ?? []).forEach((j, ji) =>
    j.arms?.forEach((arm) => endsAt[arm.ribbon] && (endsAt[arm.ribbon][arm.head ? 0 : 1] = ji)),
  );
  const decks = polys.flatMap((poly, p) => (poly.deck ? [{ poly, p }] : []));
  for (let changed = decks.length > 0; changed;) {
    changed = false;
    for (const { poly, p } of decks) {
      const [head, tail] = endsAt[p];
      if (head === undefined || tail === undefined) continue;
      const climb = climbOf(poly) * lengthOf(poly.pts);
      for (const [a, b] of [
        [head, tail],
        [tail, head],
      ])
        if (junctionLift[a] > junctionLift[b] + climb + 1e-3) {
          junctionLift[a] = junctionLift[b] + climb;
          changed = true;
        }
    }
  }

  const overWater = waterEnabled
    ? levelsOverWater(polys, gen.junctions ?? [], gen.heightAt, gen.waterAt)
    : [];

  const profiles: RoadProfile[] = [];
  /** Paths meet streets without a junction: over water they end level with the bridge beside them. */
  const bridgeBeside = ([x, z]: [number, number]) => {
    let [best, level]: [number, number | undefined] = [JOINS, undefined];
    if (gen.heightAt(x, z) < floorAt(x, z))
      for (const road of profiles)
        for (let i = 0; i < road.n; i++) {
          const away = Math.hypot(road.x[i] - x, road.z[i] - z) - road.width / 2;
          if (!road.foot && away < best) [best, level] = [away, road.y[i]];
        }
    return level;
  };
  polys.forEach((poly, p) => {
    const { width } = poly;
    const [headLevel, tailLevel] = [0, 1].map(
      (end) =>
        overWater[endsAt[p][end] ?? -1] ??
        (poly.foot ? bridgeBeside(poly.pts[end && poly.pts.length - 1]) : undefined),
    );
    const samples: [number, number][] = [];
    const pts = roundRoadBends(poly.pts, width * 0.8);
    // Resample: subdivide long segments so the ribbon follows the terrain.
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1];
      const [bx, bz] = pts[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
      for (let s = i === 1 ? 0 : 1; s <= steps; s++)
        samples.push([ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps]);
    }
    const n = samples.length;
    // Corners left by tracing or by junction cuts soften over a few samples,
    // which keeps curbs from folding over on the inside of a kink.
    for (let round = 0; round < 6; round++) {
      let [px, pz] = samples[0];
      for (let i = 1; i + 1 < n; i++) {
        const [cx, cz] = samples[i];
        const [qx, qz] = samples[i + 1];
        samples[i] = [cx / 2 + (px + qx) / 4, cz / 2 + (pz + qz) / 4];
        [px, pz] = [cx, cz];
      }
    }
    const profile: RoadProfile = {
      width,
      lanes: laneCount(width, poly.lanes, poly.oneway),
      oneway: !!poly.oneway,
      foot: !!poly.foot,
      walk: poly.walk,
      n,
      x: new Float32Array(n),
      z: new Float32Array(n),
      y: new Float32Array(n),
      ground: new Float32Array(n),
      nx: new Float32Array(n),
      nz: new Float32Array(n),
      limitRight: new Float32Array(n).fill(FREE),
      limitLeft: new Float32Array(n).fill(FREE),
      seam: [new Float32Array(n).fill(FREE), new Float32Array(n).fill(FREE)],
      seamLevel: [new Float32Array(n), new Float32Array(n)],
      s: new Float32Array(n),
      length: 0,
    };
    profiles.push(profile);
    if (n < 2) return;

    // Water crossings become straight, evenly graded bridge spans: the run
    // of underwater samples snaps onto the chord between its two shore
    // anchors and gets a level deck height (never below the bridge floor).
    const span =
      waterEnabled && poly.deck === undefined
        ? straightenWaterSpans(samples, gen.heightAt, gen.waterAt, BRIDGE_FREEBOARD, [
            headLevel,
            tailLevel,
          ])
        : null;
    // Ribbons are trimmed at junctions, but trims are capped, so short blocks
    // between close junctions can still overlap a neighbor — a micro-stagger
    // keeps those from z-fighting while staying visually coplanar.
    const lift = (poly.foot ? 0.07 : 0.105) + (p % 6) * 0.004;

    for (let i = 1; i < n; i++)
      profile.s[i] =
        profile.s[i - 1] +
        Math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1]);
    profile.length = profile.s[n - 1];

    for (const [i, j] of runsOf((span ?? []).map((height) => height !== null))) {
      const length = profile.s[j] - profile.s[i];
      const camber = Math.min(HIGHEST_CAMBER, length * CAMBER);
      for (let k = i; k <= j && length > 8; k++) {
        const t = (profile.s[k] - profile.s[i]) / length;
        span![k]! += camber * 4 * t * (1 - t);
      }
    }
    /** A bridge over other streets: straight from end to end, plus the rise in between. */
    const level = (i: number) => Math.max(gen.heightAt(...samples[i]), floorAt(...samples[i]));
    let over: number[] | null = null;
    if (poly.deck !== undefined) {
      const { deck } = poly;
      const [from, to] = [headLevel ?? level(0), tailLevel ?? level(n - 1)];
      const [head, tail] = [0, n - 1].map((i, end) => {
        const joint = endsAt[p][end];
        if (joint !== undefined) return junctionLift[joint];
        // Off the map it carries on at full height.
        return Math.max(Math.abs(samples[i][0]), Math.abs(samples[i][1])) > gen.size / 2 - 2
          ? deck
          : 0;
      });
      over = soften(
        samples.map((_, i) => {
          const s = profile.s[i];
          const rise = Math.min(
            deck,
            head + climbOf(poly) * s,
            tail + climbOf(poly) * (profile.length - s),
          );
          return Math.max(from + ((to - from) * s) / profile.length + rise, level(i));
        }),
        6,
      );
    }

    for (let i = 0; i < n; i++) {
      const [cx, cz] = samples[i];
      const [qx, qz] = samples[Math.max(0, i - 1)];
      const [rx, rz] = samples[Math.min(n - 1, i + 1)];
      let dinx = cx - qx;
      let dinz = cz - qz;
      let doutx = rx - cx;
      let doutz = rz - cz;
      const inLength = Math.hypot(dinx, dinz) || 1;
      const outLength = Math.hypot(doutx, doutz) || 1;
      dinx /= inLength;
      dinz /= inLength;
      doutx /= outLength;
      doutz /= outLength;
      // Endpoints have no incoming/outgoing neighbor — their direction is a
      // zero vector, which would drive the miter denominator to its clamp
      // and flare the ribbon end to double width. Use the one real tangent.
      if (i === 0) {
        dinx = doutx;
        dinz = doutz;
      } else if (i === n - 1) {
        doutx = dinx;
        doutz = dinz;
      }
      // Miter direction: perpendicular of the averaged tangent, scaled so
      // the ribbon keeps its width through the bend (capped for hairpins).
      let mx = dinx + doutx;
      let mz = dinz + doutz;
      const mLen = Math.hypot(mx, mz);
      if (mLen < 1e-4) {
        mx = dinx;
        mz = dinz;
      } else {
        mx /= mLen;
        mz /= mLen;
      }
      const stretch = 1 / Math.max(0.5, mx * doutx + mz * doutz);
      profile.x[i] = cx;
      profile.z[i] = cz;
      profile.nx[i] = -mz * stretch;
      profile.nz[i] = mx * stretch;
      const ground = gen.heightAt(cx, cz);
      profile.ground[i] = ground;
      profile.y[i] = (over?.[i] ?? span?.[i] ?? level(i)) + lift;

      const turn = dinx * doutz - dinz * doutx;
      if (Math.abs(turn) > 0.02 && i > 0 && i < n - 1) {
        const radius = ((inLength + outLength) / 2 / Math.abs(turn)) * 0.95;
        (turn > 0 ? profile.limitRight : profile.limitLeft)[i] = Math.max(width / 2, radius);
      }
    }
    // Paths go down walls by a flight of stairs, not over the edge.
    if (poly.foot)
      for (const by of [1, -1])
        for (let i = by > 0 ? 1 : n - 2; i in samples; i += by)
          profile.y[i] = Math.max(
            profile.y[i],
            profile.y[i - by] - PATH_CLIMB * Math.abs(profile.s[i] - profile.s[i - by]),
          );
    // Neighbors share a limit so the inside edge stays a clean curve.
    for (const limits of [profile.limitRight, profile.limitLeft]) {
      const raw = limits.slice();
      for (let i = 0; i < n; i++)
        for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++)
          limits[i] = Math.min(limits[i], raw[k]);
    }
  });

  const taken = shareLand(profiles, gen.junctions ?? []);

  // Everything here is read off the ground once, so later cuts into the
  // terrain cannot pull a junction down with them.
  const mouths = (gen.junctions ?? []).map((j, ji) => ({
    centre:
      (overWater[ji] ?? Math.max(gen.heightAt(j.x, j.z), floorAt(j.x, j.z))) +
      (junctionLift[ji] ?? 0) +
      0.1,
    ends: (j.arms ?? [])
      .map((arm) => ({ road: profiles[arm.ribbon], head: arm.head }))
      .filter(({ road }) => road?.n > 1)
      .map(({ road, head }) => {
        const i = head ? 0 : road.n - 1;
        const half = road.width / 2 + CURB_WIDTH + (road.walk ?? SIDEWALK_WIDTH);
        return { x: road.x[i], z: road.z[i], y: road.y[i], nx: road.nx[i], nz: road.nz[i], half };
      }),
  }));

  /** Height of the floor that some junctions share. */
  const level = (floor: number[], x: number, z: number) => {
    let [weight, sum] = [0, 0];
    const count = (y: number, square: number, least: number) => {
      // What lies further off than the next street hardly matters.
      const w = 1 / ((square + least) * (1 + (square / 200) ** 2));
      weight += w;
      sum += y * w;
    };
    for (const ji of floor) {
      const j = gen.junctions[ji];
      count(mouths[ji].centre, (x - j.x) ** 2 + (z - j.z) ** 2, 4);
      // Each street counts by how close its end line is, so on that line it decides alone.
      for (const end of mouths[ji].ends) {
        const dx = x - end.x;
        const dz = z - end.z;
        const along = Math.max(-end.half, Math.min(end.half, dx * end.nx + dz * end.nz));
        count(end.y, (dx - end.nx * along) ** 2 + (dz - end.nz * along) ** 2, 1e-5);
      }
    }
    return sum / weight;
  };
  const floors = joinFloors(gen.junctions ?? [], (ji, x, z) => level([ji], x, z));

  return {
    profiles,
    corners: buildCorners(gen, profiles, taken),
    junctionAt: (ji, x, z) => level(floors[ji], x, z),
  };
}

/** Floors closer than this are one: each at a level of its own, they would meet in a step. */
const FLOOR_GAP = 3;

/** Which junctions share a floor with each junction, itself included. `at` is the level each has alone. */
function joinFloors(
  junctions: RoadJunction[],
  at: (junction: number, x: number, z: number) => number,
): number[][] {
  const floors = junctions.map((_, ji) => [ji]);
  const rims = junctions.map(({ ring }) => (ring?.length > 2 ? along(ring, 1, true) : []));
  const reach = junctions.map((j, ji) =>
    Math.max(0, ...rims[ji].map((p) => Math.hypot(p.x - j.x, p.z - j.z))),
  );
  junctions.forEach((a, i) => {
    for (let k = i + 1; k < junctions.length; k++) {
      const b = junctions[k];
      if (Math.hypot(a.x - b.x, a.z - b.z) > reach[i] + reach[k] + FLOOR_GAP) continue;
      if (floors[i] === floors[k] || !rims[i].length || !rims[k].length) continue;
      const touch = [
        ...rims[i].filter((p) => pastFloor(b.ring, p.x, p.z) < FLOOR_GAP),
        ...rims[k].filter((p) => pastFloor(a.ring, p.x, p.z) < FLOOR_GAP),
      ];
      // Not where one is up on a flyover.
      if (!touch.some(({ x, z }) => Math.abs(at(i, x, z) - at(k, x, z)) < 1.2)) continue;
      const both = [...floors[i], ...floors[k]];
      for (const ji of both) floors[ji] = both;
    }
  });
  return floors;
}

/**
 * Streets that run side by side split the strip between them along a seam, and
 * nobody lays a sidewalk over another street or into the middle of a junction.
 * Returns whether a point lies on such pavement.
 */
function shareLand(profiles: RoadProfile[], junctions: RoadJunction[]) {
  const landOf = (road: RoadProfile) => (road.foot ? road.width / 2 : streetEdge(road));
  const widest = Math.max(0, ...profiles.map(landOf));
  const spots = scatter(
    profiles.flatMap((road) =>
      Array.from({ length: road.n > 1 ? road.n : 0 }, (_, i) => {
        const stretch = Math.hypot(road.nx[i], road.nz[i]);
        return {
          road,
          i,
          x: road.x[i],
          z: road.z[i],
          rx: road.nx[i] / stretch,
          rz: road.nz[i] / stretch,
        };
      }),
    ),
    widest * 2 + PATH_GAP + 2,
  );
  type SpotOnRoad = ReturnType<typeof spots>[number];
  const floors = scatter(
    junctions.filter((j) => j.ring?.length > 2),
    widest * 2 + 4,
  );
  const onStreet = (x: number, z: number, y: number, { road, i, rx, rz, ...at }: SpotOnRoad) => {
    const [dx, dz] = [x - at.x, z - at.z];
    return (
      !road.foot &&
      Math.abs(dx * rx + dz * rz) < road.width / 2 - 0.1 &&
      Math.abs(dx * rz - dz * rx) < 1.4 &&
      Math.abs(road.y[i] - y) < SAME_LEVEL
    );
  };
  const onFloor = (x: number, z: number, own?: RoadJunction) =>
    floors(x, z).some((j) => {
      if (j === own) return false;
      // The ring runs clockwise: inside, every edge has the point on its right.
      return j.ring.every(([ax, az], k) => {
        const [bx, bz] = j.ring[(k + 1) % j.ring.length];
        const out = (bx - ax) * (z - az) - (bz - az) * (x - ax);
        return out < -0.4 * Math.hypot(bx - ax, bz - az);
      });
    });

  const joints = new Map<string, RoadJunction>();
  for (const j of junctions)
    for (const arm of j.arms ?? []) joints.set(`${arm.ribbon}:${arm.head}`, j);

  profiles.forEach((road, ribbon) => {
    if (road.n < 2) return;
    const [half, land] = [road.width / 2, landOf(road)];
    for (let i = 0; i < road.n; i++) {
      const [x, z, y] = [road.x[i], road.z[i], road.y[i]];
      const stretch = Math.hypot(road.nx[i], road.nz[i]);
      const [rx, rz] = [road.nx[i] / stretch, road.nz[i] / stretch];
      const beside = spots(x, z).filter(
        (spot) =>
          spot.road !== road &&
          Math.abs(spot.road.y[spot.i] - y) < SAME_LEVEL &&
          Math.hypot(spot.x - x, spot.z - z) < land + landOf(spot.road) + PATH_GAP + 2,
      );
      for (const { road: other, i: k, rx: qx, rz: qz, ...at } of beside) {
        const [dx, dz] = [at.x - x, at.z - z];
        const ahead = dx * rz - dz * rx;
        const turn = rx * qx + rz * qz;
        if (Math.abs(ahead) > 1.5 || Math.abs(turn) < 0.94) continue;
        // Where the centre of the other street crosses this cross-section.
        const off = dx * rx + dz * rz - (ahead * (qz * rx - qx * rz)) / turn;
        const [away, next, theirs] = [Math.abs(off), other.width / 2, landOf(other)];
        const path = road.foot || other.foot;
        const bridge = raised(road, i) && raised(other, k);
        const gap = bridge ? (path ? PATH_GAP : DECK_GAP) : path ? -FREE : 0;
        if (away - land - theirs > gap) continue;
        const seam =
          away < half + next
            ? (half + away - next) / 2
            : clamp((land + away - theirs) / 2, half, away - next);
        const n = off > 0 ? 0 : 1;
        if (seam >= road.seam[n][i]) continue;
        road.seam[n][i] = seam;
        // A path is level with the sidewalk it joins, a curb above the street.
        const step = road.foot === other.foot ? 0 : road.foot ? CURB_HEIGHT : -CURB_HEIGHT;
        road.seamLevel[n][i] = (y + other.y[k] + step) / 2;
      }
    }
    road.seam.forEach((seam, n) => {
      const level = road.seamLevel[n];
      const runs = runsOf(Array.from(seam, (offset) => offset < FREE));
      for (const [from, to] of runs)
        for (const values of [seam, level])
          values.set(soften(Array.from(values.slice(from, to + 1)), 3), from);
      // The seam carries on past a side street of the neighbor and to the end
      // of this street, where the pavement alone has to close the strip.
      const carry = (from: number, to: number) => {
        const [a, b] = [Math.max(from, 0), Math.min(to, road.n - 1)];
        if (road.s[b] - road.s[a] > (a === from && b === to ? 25 : 8)) return;
        for (let i = from + 1; i < to; i++)
          for (const values of [seam, level]) {
            const [head, tail] = [values[a === from ? a : b], values[b === to ? b : a]];
            values[i] = head + ((tail - head) * (i - from)) / (to - from);
            const room = values[i] - half;
            if (values === seam && room > 0 && room < CURB_ROOM) values[i] += room + 0.2;
          }
      };
      runs.forEach(([from, to], r) => {
        if (!r && from) carry(-1, from);
        if (runs[r + 1]) carry(to, runs[r + 1][0]);
        else if (to < road.n - 1) carry(to, road.n);
      });
      const limits = n ? road.limitLeft : road.limitRight;
      for (let i = 0; i < road.n; i++) limits[i] = Math.min(limits[i], Math.max(half, seam[i]));
      if (road.foot) return;
      const side = n ? -1 : 1;
      for (let i = 0; i < road.n; i++) {
        const reach = land * Math.hypot(road.nx[i], road.nz[i]) + 2;
        const near = spots(road.x[i], road.z[i]).filter(
          (spot) =>
            spot.road !== road &&
            Math.hypot(spot.x - road.x[i], spot.z - road.z[i]) < reach + spot.road.width / 2,
        );
        const own = joints.get(`${ribbon}:${i === 0}`);
        for (let o = half + 0.3; o < Math.min(land, limits[i]); o += 0.4) {
          const [x, z] = besideStreet(road, i, o, side);
          if (
            !near.some((spot) => onStreet(x, z, road.y[i], spot)) &&
            !onFloor(x, z, i === 0 || i === road.n - 1 ? own : undefined)
          )
            continue;
          limits[i] = o - 0.3;
        }
      }
      const walks = Array.from(limits, (_, i) => roomBeside(road, i, side, land - half) > 0);
      for (const [from, to] of runsOf(walks))
        if ((from > 0 || to < road.n - 1) && road.s[to] - road.s[from] < SHORTEST_WALK)
          limits.fill(half, from, to + 1);
    });
  });

  return (x: number, z: number, y: number, junction: RoadJunction) => {
    const arms = (junction.arms ?? []).map((arm) => profiles[arm.ribbon]);
    return (
      onFloor(x, z, junction) ||
      spots(x, z).some((spot) => !arms.includes(spot.road) && onStreet(x, z, y, spot))
    );
  };
}

/** How far below the pavement the ground under it is cut. */
const BED = 0.17;
/** A step beside a street needs at least this height for a wall, and less where it leads into water. */
const WALL_FROM = 1;
const SEAWALL_FROM = 0.5;
export const WALL_THICKNESS = 0.32;

/**
 * Finds where a street runs along a step in the ground, notes how high the
 * ground behind it stands, and cuts the ground under the wall that goes there.
 * `natural` is the ground before any street was laid.
 */
export function raiseWalls(
  gen: GeneratedWorld,
  waterEnabled: boolean,
  natural: (x: number, z: number) => number,
) {
  const cell = gen.size / (gen.res - 1);
  const quays = scatter(
    (gen.quays ?? []).flatMap((quay) => quay.pts),
    5,
  );
  for (const road of roadSurface(gen, waterEnabled).profiles) {
    if (road.foot || road.n < 4) continue;
    const edge = streetEdge(road);
    const spacing = road.length / (road.n - 1);
    const behind = (side: number) => {
      const spots = Array.from({ length: road.n }, (_, i) =>
        besideStreet(road, i, edge + WALL_THICKNESS / 2, side),
      );
      const ground = spots.map(([x, z]) => natural(x, z));
      const marks = tidyRuns(
        spots.map((spot, i) => {
          const [x, z] = besideStreet(road, i, edge + cell * 1.4, side);
          if (Math.max(Math.abs(x), Math.abs(z)) > gen.size / 2 || raised(road, i)) return false;
          const step = gen.heightAt(x, z) - road.y[i];
          if (waterEnabled && gen.heightAt(x, z) < gen.waterAt(x, z))
            return (
              road.y[i] - ground[i] > SEAWALL_FROM &&
              !quays(...spot).some((p) => Math.hypot(p.x - spot[0], p.z - spot[1]) < 5)
            );
          return (
            Math.abs(step) > WALL_FROM && (ground[i] - road.y[i]) * Math.sign(step) > WALL_FROM
          );
        }),
        5 / spacing,
        9 / spacing,
      );
      const out = new Float32Array(road.n).fill(NaN);
      for (const [from, to] of runsOf(marks)) {
        // A wall that holds back a hill comes down to a curb over its last two cells.
        const tops = soften(ground.slice(from, to + 1), 4).map((top, k) => {
          const [s, low] = [road.s[from + k], road.y[from + k] + 0.3];
          const inner = Math.min(s - road.s[from], road.s[to] - s) / (cell * 2);
          return top > low ? low + (top - low) * Math.min(1, inner) : top;
        });
        out.set(tops, from);
        const line = tops.map((height, k): StepPoint => {
          const [x, z] = spots[from + k];
          const street = road.y[from + k] - BED;
          return { x, z, high: Math.max(height, street), low: Math.min(height, street) };
        });
        // The line keeps the high ground on its right.
        const hill = ground[(from + to) >> 1] > road.y[(from + to) >> 1];
        cutGround(gen.cuts, gen, hill === side > 0 ? line : line.reverse());
      }
      return out;
    };
    road.walls = [behind(1), behind(-1)];
  }
}

/**
 * Lowers the ground under streets and junctions to just below their pavement.
 * The terrain's triangles are wider than a sidewalk, so without this they show
 * through wherever a street crosses a slope.
 */
export function cutRoadbeds(gen: GeneratedWorld, waterEnabled: boolean) {
  const { heights, res, size, cuts } = gen;
  const surface = roadSurface(gen, waterEnabled);
  const half = size / 2;
  const cell = size / (res - 1);
  const lower = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    level: (x: number, z: number, onCut?: boolean) => number,
  ) => {
    const from = (v: number) => Math.max(0, Math.ceil((v + half) / cell));
    const to = (v: number) => Math.min(res - 1, Math.floor((v + half) / cell));
    for (let gz = from(z0); gz <= to(z1); gz++)
      for (let gx = from(x0); gx <= to(x1); gx++) {
        const k = gz * res + gx;
        const [x, z] = [gx * cell - half, gz * cell - half];
        heights[k] = Math.min(heights[k], level(x, z) - BED);
        // The top of a quay that a street runs out over.
        const [alongX, alongZ] = [cuts.get(k * 2), cuts.get(k * 2 + 1)];
        if (alongX) alongX.high = Math.min(alongX.high, level(x + alongX.t * cell, z, true) - BED);
        if (alongZ) alongZ.high = Math.min(alongZ.high, level(x, z + alongZ.t * cell, true) - BED);
      }
  };

  for (const road of surface.profiles) {
    const edge = road.foot ? road.width / 2 : streetEdge(road);
    const reach = edge + cell * 0.75;
    // Next to where a wall ends the ground behind it comes down to the street, too:
    // the triangles that reach past the end would lie across the sidewalk.
    const past = Math.ceil(cell / (road.length / (road.n - 1)));
    const walls = (road.walls ?? []).map((wall) =>
      Array.from(wall, (_, i) =>
        [i - past, i, i + past].every((k) => k >= 0 && k < road.n && !Number.isNaN(wall[k])),
      ),
    );
    for (let i = 0; i + 1 < road.n; i++) {
      const j = i + 1;
      // Bridges and flyovers have no bed.
      if (raised(road, i) || raised(road, j)) continue;
      const [right, left] = walls.map((wall) => wall[i] && wall[j]);
      const [ax, az, bx, bz] = [road.x[i], road.z[i], road.x[j], road.z[j]];
      const run = (bx - ax) ** 2 + (bz - az) ** 2;
      if (run < 1e-6) continue;
      lower(
        Math.min(ax, bx) - reach,
        Math.max(ax, bx) + reach,
        Math.min(az, bz) - reach,
        Math.max(az, bz) + reach,
        (x, z, onCut) => {
          const t = ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / run;
          if (t < -0.02 || t > 1.02) return Infinity;
          const off = ((z - az) * (bx - ax) - (x - ax) * (bz - az)) / Math.sqrt(run);
          const walled = off > 0 ? right : left;
          return Math.abs(off) > (walled ? edge + (onCut ? 0 : WALL_THICKNESS / 2) : reach)
            ? Infinity
            : road.y[i] + (road.y[j] - road.y[i]) * t;
        },
      );
    }
  }
  (gen.junctions ?? []).forEach((j, ji) => {
    if (!j.ring || j.ring.length < 3 || !j.arms?.length) return;
    if (surface.junctionAt(ji, j.x, j.z) - gen.heightAt(j.x, j.z) > 0.6) return;
    const margin = CURB_WIDTH + SIDEWALK_WIDTH + cell * 0.75;
    const xs = j.ring.map((p) => p[0]);
    const zs = j.ring.map((p) => p[1]);
    lower(
      Math.min(...xs) - margin,
      Math.max(...xs) + margin,
      Math.min(...zs) - margin,
      Math.max(...zs) + margin,
      (x, z) => {
        if (pastFloor(j.ring, x, z) > margin) return Infinity;
        // Where streets meet on a slope the floor is steep and its triangles
        // are not: the ground clears the lowest floor within reach.
        const r = cell * 0.7;
        return Math.min(
          ...[
            [0, 0],
            [r, 0],
            [-r, 0],
            [0, r],
            [0, -r],
          ].map(([dx, dz]) => surface.junctionAt(ji, x + dx, z + dz)),
        );
      },
    );
  });
}

const CORNER_STEPS = 8;
/** Streets that leave a junction in nearly the same direction, in radians. */
const SIDE_BY_SIDE = 0.35;

/**
 * Walks around each junction and links every arm's edge to its neighbor's
 * with a curve that leaves one street and enters the next without a kink.
 */
function buildCorners(
  gen: GeneratedWorld,
  profiles: RoadProfile[],
  taken: ReturnType<typeof shareLand>,
): RoadCorner[] {
  const corners: RoadCorner[] = [];
  (gen.junctions ?? []).forEach((junction, ji) => {
    const arms = (junction.arms ?? [])
      .filter((arm) => profiles[arm.ribbon]?.n > 1)
      .map((arm) => {
        const p = profiles[arm.ribbon];
        const a = arm.head ? 0 : p.n - 1;
        const b = arm.head ? 1 : p.n - 2;
        const len = Math.hypot(p.x[b] - p.x[a], p.z[b] - p.z[a]) || 1;
        const tx = (p.x[b] - p.x[a]) / len;
        const tz = (p.z[b] - p.z[a]) / len;
        return {
          ...arm,
          x: p.x[a],
          z: p.z[a],
          tx,
          tz,
          half: p.width / 2,
          angle: Math.atan2(tz, tx),
        };
      })
      .sort((a, b) => a.angle - b.angle);
    if (arms.length < 2) return;
    // Streets that leave side by side share one edge, from the leftmost to the rightmost.
    const first = arms.findIndex((arm, i) => {
      const last = arms[(i + arms.length - 1) % arms.length].angle;
      return (arm.angle - last + Math.PI * 2) % (Math.PI * 2) >= SIDE_BY_SIDE;
    });
    const bundles: (typeof arms)[] = [];
    for (const arm of arms.slice(first).concat(arms.slice(0, first))) {
      const bundle = bundles[bundles.length - 1];
      const turn =
        bundle && (arm.angle - bundle[bundle.length - 1].angle + Math.PI * 2) % (Math.PI * 2);
      if (turn < SIDE_BY_SIDE) bundle.push(arm);
      else bundles.push([arm]);
    }
    for (const bundle of bundles) {
      const { tx, tz } = bundle[0];
      bundle.sort((a, b) => (a.z - b.z) * tx - (a.x - b.x) * tz);
    }
    bundles.forEach((bundle, i) => {
      const a = bundle[bundle.length - 1];
      const b = bundles[(i + 1) % bundles.length][0];
      const gap = bundles[1] ? (b.angle - a.angle + Math.PI * 2) % (Math.PI * 2) : Math.PI * 2;
      const corner: RoadCorner = {
        junction: ji,
        // Looking out from the junction, the gap is right of `a` and left of `b`.
        from: { ribbon: a.ribbon, head: a.head, side: a.head ? 1 : -1 },
        to: { ribbon: b.ribbon, head: b.head, side: b.head ? -1 : 1 },
        outward: gap > Math.PI * 1.02,
        room: [0, 0],
        curve: (offset) => {
          const p0: [number, number] = [
            a.x - a.tz * (a.half + offset),
            a.z + a.tx * (a.half + offset),
          ];
          const p2: [number, number] = [
            b.x + b.tz * (b.half + offset),
            b.z - b.tx * (b.half + offset),
          ];
          // Where the two edges would meet if they carried straight on.
          const cross = a.tx * b.tz - a.tz * b.tx;
          let cx = (p0[0] + p2[0]) / 2;
          let cz = (p0[1] + p2[1]) / 2;
          if (Math.abs(cross) > 0.08) {
            const dx = p2[0] - p0[0];
            const dz = p2[1] - p0[1];
            const t = (dx * b.tz - dz * b.tx) / cross;
            const u = (dx * a.tz - dz * a.tx) / cross;
            const reach = Math.hypot(dx, dz) * 1.5;
            if (t <= 0 && u <= 0 && -t < reach && -u < reach) {
              cx = p0[0] + a.tx * t;
              cz = p0[1] + a.tz * t;
            }
          }
          const out: [number, number][] = [];
          for (let k = 0; k <= CORNER_STEPS; k++) {
            const t = k / CORNER_STEPS;
            const q = 1 - t;
            out.push([
              q * q * p0[0] + 2 * q * t * cx + t * t * p2[0],
              q * q * p0[1] + 2 * q * t * cz + t * t * p2[1],
            ]);
          }
          return out;
        },
      };
      corners.push(corner);
    });
  });
  const open = corners.filter(({ from, to, junction, curve }) => {
    const [road, next] = [profiles[from.ribbon], profiles[to.ribbon]];
    const spots = curve(CURB_WIDTH + SIDEWALK_WIDTH / 2);
    const level = road.y[from.head ? 0 : road.n - 1];
    const free = ![2, 4, 6].some((k) => taken(...spots[k], level, gen.junctions[junction]));
    // A short street gets no sidewalk that does not lead on.
    if (!free || road.walk === 0 || next.walk === 0)
      for (const { ribbon, side } of [from, to]) {
        const { length, width, limitRight, limitLeft } = profiles[ribbon];
        if (length < SHORTEST_WALK) (side > 0 ? limitRight : limitLeft).fill(width / 2);
      }
    return free;
  });
  for (const corner of open)
    corner.room = [corner.from, corner.to].map(({ ribbon, head, side }) => {
      const road = profiles[ribbon];
      return roomBeside(road, head ? 0 : road.n - 1, side, streetEdge(road) - road.width / 2);
    }) as [number, number];
  return corners;
}

/** Bridge decks over water as [x, z, height, half width] runs, for whoever walks across. */
export function bridgeDecks(gen: GeneratedWorld, waterEnabled: boolean): number[] {
  if (!waterEnabled || !gen.roadPolylines?.length) return [];
  const decks: number[] = [];
  for (const road of roadSurface(gen, waterEnabled).profiles)
    for (let i = 0; i < road.n; i++)
      if (raised(road, i) && road.ground[i] < gen.waterAt(road.x[i], road.z[i]))
        decks.push(road.x[i], road.z[i], road.y[i], road.foot ? road.width / 2 : streetEdge(road));
  return decks;
}
