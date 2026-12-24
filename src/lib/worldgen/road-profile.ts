import type { GeneratedWorld } from '@/types/world';
import { straightenWaterSpans } from './bridges';
import { CURB_WIDTH, SIDEWALK_WIDTH } from './grading';
import { roundRoadBends } from './road-network';

/** Deck height above the water surface for road spans over water. */
export const BRIDGE_FREEBOARD = 1.1;
/** Longest slope from street level up to a flyover deck. */
const RAMP = 45;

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
}

/** The curved edge between two neighboring arms of a junction. */
export interface RoadCorner {
  junction: number;
  /** Ribbon ends it runs between. `side` is 1 for a ribbon's right edge, -1 for its left. */
  from: { ribbon: number; head: boolean; side: 1 | -1 };
  to: { ribbon: number; head: boolean; side: 1 | -1 };
  /** The edge bows away from the junction, past the straight line between the arms. */
  outward: boolean;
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
  const polys =
    gen.roadPolylines ??
    gen.roads.map((seg) => ({
      pts: [
        [seg.ax, seg.az],
        [seg.bx, seg.bz],
      ] as [number, number][],
      width: seg.width,
    }));

  // A junction is only up in the air when everything meeting there is.
  const junctionLift = (gen.junctions ?? []).map((j) => {
    const decks = (j.arms ?? []).map((arm) => polys[arm.ribbon]?.deck ?? 0);
    return decks.length ? Math.min(...decks) : 0;
  });
  const headLift = new Map<number, number>();
  const tailLift = new Map<number, number>();
  (gen.junctions ?? []).forEach((j, ji) =>
    j.arms?.forEach((arm) => (arm.head ? headLift : tailLift).set(arm.ribbon, junctionLift[ji])),
  );

  const profiles: RoadProfile[] = [];
  polys.forEach((poly, p) => {
    const { width } = poly;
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
      limitRight: new Float32Array(n).fill(1e3),
      limitLeft: new Float32Array(n).fill(1e3),
      s: new Float32Array(n),
      length: 0,
    };
    profiles.push(profile);
    if (n < 2) return;

    // Water crossings become straight, evenly graded bridge spans: the run
    // of underwater samples snaps onto the chord between its two shore
    // anchors and gets a level deck height (never below the bridge floor).
    const span =
      waterEnabled && !poly.deck
        ? straightenWaterSpans(samples, gen.heightAt, gen.waterAt, BRIDGE_FREEBOARD)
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

    const deck = poly.deck ?? 0;
    const ramp = Math.min(RAMP, profile.length * 0.45);
    const raise = (s: number) => {
      if (!deck) return 0;
      const climb = (from: number, distance: number) => {
        const t = Math.min(1, distance / Math.max(1, ramp));
        return from + (deck - from) * t * t * (3 - 2 * t);
      };
      // An end with no junction runs off the map at full height.
      return Math.min(
        climb(headLift.get(p) ?? deck, s),
        climb(tailLift.get(p) ?? deck, profile.length - s),
      );
    };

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
      profile.y[i] = (span?.[i] ?? Math.max(ground, floorAt(cx, cz))) + raise(profile.s[i]) + lift;

      const turn = dinx * doutz - dinz * doutx;
      if (Math.abs(turn) > 0.02 && i > 0 && i < n - 1) {
        const radius = ((inLength + outLength) / 2 / Math.abs(turn)) * 0.95;
        (turn > 0 ? profile.limitRight : profile.limitLeft)[i] = Math.max(width / 2, radius);
      }
    }
    // Neighbors share a limit so the inside edge stays a clean curve.
    for (const limits of [profile.limitRight, profile.limitLeft]) {
      const raw = limits.slice();
      for (let i = 0; i < n; i++)
        for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++)
          limits[i] = Math.min(limits[i], raw[k]);
    }
  });

  // Everything here is read off the ground once, so later cuts into the
  // terrain cannot pull a junction down with them.
  const mouths = (gen.junctions ?? []).map((j, ji) => ({
    centre: Math.max(gen.heightAt(j.x, j.z), floorAt(j.x, j.z)) + (junctionLift[ji] ?? 0) + 0.1,
    ends: (j.arms ?? [])
      .map((arm) => ({ road: profiles[arm.ribbon], head: arm.head }))
      .filter(({ road }) => road?.n > 1)
      .map(({ road, head }) => {
        const i = head ? 0 : road.n - 1;
        const half = road.width / 2 + CURB_WIDTH + (road.walk ?? SIDEWALK_WIDTH);
        return { x: road.x[i], z: road.z[i], y: road.y[i], nx: road.nx[i], nz: road.nz[i], half };
      }),
  }));

  return {
    profiles,
    corners: buildCorners(gen, profiles),
    junctionAt: (ji, x, z) => {
      const j = gen.junctions[ji];
      const { centre, ends } = mouths[ji];
      // Each street counts by how close its end line is, so on that line it decides alone.
      let weight = 1 / ((x - j.x) ** 2 + (z - j.z) ** 2 + 4);
      let sum = centre * weight;
      for (const end of ends) {
        const dx = x - end.x;
        const dz = z - end.z;
        const along = Math.max(-end.half, Math.min(end.half, dx * end.nx + dz * end.nz));
        const w = 1 / ((dx - end.nx * along) ** 2 + (dz - end.nz * along) ** 2 + 1e-5);
        sum += end.y * w;
        weight += w;
      }
      return sum / weight;
    },
  };
}

/** How far below the pavement the ground under it is cut. */
const BED = 0.17;

/**
 * Lowers the ground under streets and junctions to just below their pavement.
 * The terrain's triangles are wider than a sidewalk, so without this they show
 * through wherever a street crosses a slope.
 */
export function cutRoadbeds(gen: GeneratedWorld, waterEnabled: boolean) {
  const { heights, res, size } = gen;
  const surface = roadSurface(gen, waterEnabled);
  const half = size / 2;
  const cell = size / (res - 1);
  const lower = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    level: (x: number, z: number) => number,
  ) => {
    const from = (v: number) => Math.max(0, Math.ceil((v + half) / cell));
    const to = (v: number) => Math.min(res - 1, Math.floor((v + half) / cell));
    for (let gz = from(z0); gz <= to(z1); gz++)
      for (let gx = from(x0); gx <= to(x1); gx++) {
        const k = gz * res + gx;
        const y = level(gx * cell - half, gz * cell - half) - BED;
        if (y < heights[k]) heights[k] = y;
      }
  };

  for (const road of surface.profiles) {
    const walk = road.foot ? 0 : CURB_WIDTH + (road.walk ?? SIDEWALK_WIDTH);
    const reach = road.width / 2 + walk + cell * 0.75;
    for (let i = 0; i + 1 < road.n; i++) {
      const j = i + 1;
      // Bridges and flyovers have no bed.
      if (road.y[i] - road.ground[i] > 0.42 || road.y[j] - road.ground[j] > 0.42) continue;
      const [ax, az, bx, bz] = [road.x[i], road.z[i], road.x[j], road.z[j]];
      const run = (bx - ax) ** 2 + (bz - az) ** 2;
      if (run < 1e-6) continue;
      lower(
        Math.min(ax, bx) - reach,
        Math.max(ax, bx) + reach,
        Math.min(az, bz) - reach,
        Math.max(az, bz) + reach,
        (x, z) => {
          const t = ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / run;
          if (t < -0.02 || t > 1.02) return Infinity;
          const d = Math.abs((x - ax) * (bz - az) - (z - az) * (bx - ax)) / Math.sqrt(run);
          return d > reach ? Infinity : road.y[i] + (road.y[j] - road.y[i]) * t;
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
        // The ring runs clockwise, so a point is inside when no edge has it on its left.
        for (let k = 0; k < j.ring.length; k++) {
          const [ax, az] = j.ring[k];
          const [bx, bz] = j.ring[(k + 1) % j.ring.length];
          const out =
            ((bx - ax) * (z - az) - (bz - az) * (x - ax)) / (Math.hypot(bx - ax, bz - az) || 1);
          if (out > margin) return Infinity;
        }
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

/**
 * Walks around each junction and links every arm's edge to its neighbor's
 * with a curve that leaves one street and enters the next without a kink.
 */
function buildCorners(gen: GeneratedWorld, profiles: RoadProfile[]): RoadCorner[] {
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
    arms.forEach((a, i) => {
      const b = arms[(i + 1) % arms.length];
      const gap = (b.angle - a.angle + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
      if (gap < 0.35) return; // two streets leaving side by side share one edge
      corners.push({
        junction: ji,
        // Looking out from the junction, the gap is right of `a` and left of `b`.
        from: { ribbon: a.ribbon, head: a.head, side: a.head ? 1 : -1 },
        to: { ribbon: b.ribbon, head: b.head, side: b.head ? -1 : 1 },
        outward: gap > Math.PI * 1.02,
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
      });
    });
  });
  return corners;
}

/** Bridge decks over water as [x, z, height, half width] runs, for whoever walks across. */
export function bridgeDecks(gen: GeneratedWorld, waterEnabled: boolean): number[] {
  if (!waterEnabled || !gen.roadPolylines?.length) return [];
  const decks: number[] = [];
  for (const road of roadSurface(gen, waterEnabled).profiles)
    for (let i = 0; i < road.n; i++)
      if (road.y[i] - road.ground[i] > 0.42 && road.ground[i] < gen.waterAt(road.x[i], road.z[i]))
        decks.push(
          road.x[i],
          road.z[i],
          road.y[i],
          road.width / 2 + (road.foot ? 0 : CURB_WIDTH + (road.walk ?? SIDEWALK_WIDTH)),
        );
  return decks;
}
