/**
 * Shores. Where streets or houses stand by the water the bank becomes a quay:
 * a wall that drops straight to the bed. Everywhere else the ground slopes in.
 */

import type { Point } from '@/lib/polygon';
import { clamp, lerp } from '@/lib/utils';
import type { BuildingInstance, GroundCut, Quay, RoadPolyline } from '@/types/world';
import { cutGround, type Grid } from './cuts';
import { BED, WET, streetEdge } from './grading';
import { makeSampler } from './heightfield';
import { along, runsOf, scatter, soften, tidyRuns } from './near';
import { outlineOf } from './place';

type Sampler = (x: number, z: number) => number;

/** A street this close to the water has a quay, and so has a house. */
const STREET_REACH = 13;
const HOUSE_REACH = 8;
/** Quays shorter than this stay a bank, and gaps shorter than that are walled too. */
const SHORTEST = 24;
const GAP = 14;
/** The bed in front of a wall lies at least this deep. */
const BED_DEPTH = 1.6;
/** Level paving behind the wall, and how far the ground stays below it. */
export const PROMENADE = 2.6;
const PAVING = 0.17;
/** Banks higher than this are cliffs, not quays. */
const HIGHEST = 9;

/** The line between water and land, land on the right. A closed shore ends where it starts. */
export function traceShore({ res, size }: Grid, depth: Float32Array): Point[][] {
  const at = new Map<number, Point>();
  const next = new Map<number, number>();
  const cell = size / (res - 1);
  const crossing = (key: number) => {
    const k = key >> 1;
    const other = k + (key & 1 ? res : 1);
    const t = clamp(depth[k] / (depth[k] - depth[other] || 1), 0, 1);
    const [gx, gz] = [k % res, Math.floor(k / res)];
    at.set(key, [
      (gx + (key & 1 ? 0 : t)) * cell - size / 2,
      (gz + (key & 1 ? t : 0)) * cell - size / 2,
    ]);
    return key;
  };
  for (let gz = 0; gz + 1 < res; gz++)
    for (let gx = 0; gx + 1 < res; gx++) {
      const k = gz * res + gx;
      const corners = [k, k + res, k + res + 1, k + 1];
      const wet = corners.map((c) => depth[c] > 0);
      if (wet[0] === wet[1] && wet[1] === wet[2] && wet[2] === wet[3]) continue;
      const edges = [k * 2 + 1, (k + res) * 2, (k + 1) * 2 + 1, k * 2];
      // Around the cell, land begins on one edge and ends on a later one.
      for (let i = 0; i < 4; i++) {
        if (!wet[i] || wet[(i + 1) % 4]) continue;
        let j = i + 1;
        while (!wet[(j + 1) % 4]) j++;
        next.set(crossing(edges[i]), crossing(edges[j % 4]));
      }
    }
  const lines: Point[][] = [];
  const seen = new Set<number>();
  const follow = (start: number) => {
    const line = [at.get(start)!];
    seen.add(start);
    for (let key = next.get(start); key !== undefined; key = next.get(key)) {
      line.push(at.get(key)!);
      if (seen.has(key)) break; // back where it started
      seen.add(key);
    }
    lines.push(line);
  };
  const inner = new Set(next.values());
  next.forEach((_, key) => !inner.has(key) && follow(key));
  next.forEach((_, key) => !seen.has(key) && follow(key));
  return lines;
}

/** Where a ground sample lies next to a set of lines: beside which one, how far off, on which side. */
interface Beside {
  line: number;
  /** The closest stretch starts at this point of the line, and the closest spot lies `t` along it. */
  i: number;
  t: number;
  distance: number;
  /** To the right of the line. */
  land: boolean;
}

function samplesBeside(
  { res, size }: Grid,
  lines: { x: number; z: number }[][],
  reach: number,
): Map<number, Beside> {
  const found = new Map<number, Beside>();
  const cell = size / (res - 1);
  const from = (v: number) => clamp(Math.ceil((v - reach + size / 2) / cell), 0, res - 1);
  const to = (v: number) => clamp(Math.floor((v + reach + size / 2) / cell), 0, res - 1);
  lines.forEach((pts, line) => {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      const [ex, ez] = [b.x - a.x, b.z - a.z];
      const run = ex * ex + ez * ez || 1;
      for (let gz = from(Math.min(a.z, b.z)); gz <= to(Math.max(a.z, b.z)); gz++)
        for (let gx = from(Math.min(a.x, b.x)); gx <= to(Math.max(a.x, b.x)); gx++) {
          const [px, pz] = [gx * cell - size / 2 - a.x, gz * cell - size / 2 - a.z];
          const u = (px * ex + pz * ez) / run;
          // Past the ends of a line nothing is beside it.
          if ((u < 0 && i === 0) || (u > 1 && i + 2 === pts.length)) continue;
          const t = clamp(u, 0, 1);
          const distance = Math.hypot(px - ex * t, pz - ez * t);
          const k = gz * res + gx;
          if (distance > reach || distance >= (found.get(k)?.distance ?? Infinity)) continue;
          found.set(k, { line, i, t, distance, land: pz * ex - px * ez > 0 });
        }
    }
  });
  return found;
}

/** Unit vector to the land side at each point of a shore. */
const landward = (pts: { x: number; z: number }[]): Point[] =>
  pts.map((_, i) => {
    const [a, b] = [pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]];
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return [(a.z - b.z) / len, (b.x - a.x) / len];
  });

/**
 * Turns the banks beside streets and houses into quays: level ground up to the
 * edge, then straight down. Marks in `locks` what lies under water.
 */
export function layQuays(
  grid: Grid,
  waterAt: Sampler,
  streets: RoadPolyline[],
  buildings: BuildingInstance[],
  locks: Uint8Array,
): Quay[] {
  const { heights, res, size } = grid;
  const cell = size / (res - 1);
  const ground = makeSampler(heights, res, size);
  const depth = heights.map(
    (h, k) => waterAt((k % res) * cell - size / 2, Math.floor(k / res) * cell - size / 2) - h,
  );
  depth.forEach((d, k) => d > 0 && (locks[k] = WET));

  const near = scatter(
    [
      ...streets
        .filter((street) => street.deck === undefined)
        .flatMap((street) =>
          along(street.pts, 4).map((spot) => ({
            ...spot,
            reach:
              street.foot || ground(spot.x, spot.z) < waterAt(spot.x, spot.z)
                ? 0
                : street.width / 2 + STREET_REACH,
            edge: street.foot ? street.width / 2 + 0.3 : streetEdge(street) + 0.5,
          })),
        ),
      ...buildings
        .filter((b) => !b.base)
        .flatMap((b) =>
          along(outlineOf(b), 4, true).map((spot) => ({ ...spot, reach: HOUSE_REACH, edge: 0 })),
        ),
    ],
    STREET_REACH + 8,
  );

  const quays: Quay[] = [];
  for (const raw of traceShore(grid, depth)) {
    if (raw.length < 4) continue;
    let line = raw;
    const closed = raw[0] === raw[raw.length - 1];
    const busy = ([x, z]: Point) =>
      near(x, z).some((spot) => Math.hypot(spot.x - x, spot.z - z) < spot.reach);
    if (closed) {
      // Start a round pond on a stretch of open bank, so no quay is cut in two.
      const from = Math.max(
        0,
        raw.findIndex((p) => !busy(p)),
      );
      line = [...raw.slice(from, -1), ...raw.slice(0, from + 1)];
    }
    const [xs, zs] = [0, 1].map((axis) =>
      soften(
        line.map((p) => p[axis]),
        5,
      ),
    );
    const shore = xs.map((x, i) => ({ x, z: zs[i], level: waterAt(x, zs[i]) }));
    const inland = landward(shore);
    const spacing =
      shore.reduce(
        (sum, p, i) => sum + (i && Math.hypot(p.x - shore[i - 1].x, p.z - shore[i - 1].z)),
        0,
      ) /
      (shore.length - 1);
    const marks = shore.map(
      ({ x, z, level }, i) =>
        busy([x, z]) &&
        level > -1e3 &&
        ground(x + inland[i][0] * 8, z + inland[i][1] * 8) - level < HIGHEST,
    );
    for (const [i, j] of runsOf(tidyRuns(marks, GAP / spacing, SHORTEST / spacing))) {
      const pts = shore.slice(i, j + 1);
      if (pts.length < 4) continue;
      // Maps draw a street along the water a little too wide: the wall stands clear of it.
      const normals = landward(pts);
      const [px, pz] = [pts.map((p) => p.x), pts.map((p) => p.z)];
      pts.forEach((p, n) => {
        let push = 0;
        for (const spot of near(p.x, p.z)) {
          const off = (p.z - spot.z) * spot.dx - (p.x - spot.x) * spot.dz;
          const ahead = Math.abs((p.x - spot.x) * spot.dx + (p.z - spot.z) * spot.dz);
          const beside = Math.abs(spot.dx * normals[n][0] + spot.dz * normals[n][1]) < 0.6;
          if (!spot.reach || !spot.edge || !beside || ahead > 4) continue;
          if (spot.edge - Math.abs(off) <= push) continue;
          push = spot.edge - Math.abs(off);
          px[n] = p.x - Math.sign(off) * spot.dz * push;
          pz[n] = p.z + Math.sign(off) * spot.dx * push;
        }
      });
      const [sx, sz] = [soften(px, 3), soften(pz, 3)];
      const levels = soften(
        pts.map((p) => p.level),
        6,
      );
      const placed = sx.map((x, n) => ({ x, z: sz[n] }));
      const behind = landward(placed);
      const tops = soften(
        placed.map(({ x, z }, n) =>
          Math.max(ground(x + behind[n][0] * 8, z + behind[n][1] * 8), levels[n] + 1),
        ),
        8,
      );
      quays.push({
        pts: placed.map(({ x, z }, n) => ({ x, z, y: tops[n], level: levels[n] })),
      });
    }
  }

  samplesBeside(
    grid,
    quays.map((quay) => quay.pts),
    8,
  ).forEach(({ line, i, t, distance, land }, k) => {
    const [a, b] = [quays[line].pts[i], quays[line].pts[i + 1]];
    if (land) {
      // The water on the far side of a narrow strip of land is not this quay's.
      if (depth[k] > 0 && distance > cell * 1.2) return;
      const back = clamp((distance - PROMENADE - cell) / 3, 0, 1);
      heights[k] = Math.max(heights[k], lerp(lerp(a.y, b.y, t), heights[k], back));
      locks[k] = 0;
    } else if (distance < cell * 1.8 && (depth[k] > 0 || distance < cell * 1.2)) {
      heights[k] = Math.min(heights[k], lerp(a.level, b.level, t) - BED_DEPTH);
      locks[k] = BED;
    }
  });

  // Leave the way open where a street runs out over the wall.
  for (const { pts } of quays) {
    const normals = landward(pts);
    pts.forEach((p, n) => {
      p.open = near(p.x, p.z).some(
        (spot) =>
          spot.edge > 0 &&
          Math.abs(spot.dx * normals[n][0] + spot.dz * normals[n][1]) >= 0.6 &&
          Math.abs((p.x - spot.x) * spot.dx + (p.z - spot.z) * spot.dz) < 4 &&
          Math.abs((p.z - spot.z) * spot.dx - (p.x - spot.x) * spot.dz) < spot.edge,
      );
    });
  }
  return quays;
}

/** Once streets and lots are graded: levels the paving behind each wall and cuts the ground along it. */
export function finishQuays(
  grid: Grid,
  quays: Quay[],
  roadway: Float32Array,
  built: Uint8Array,
  cuts: Map<number, GroundCut>,
) {
  const { heights, res, size } = grid;
  const cell = size / (res - 1);
  const ground = makeSampler(heights, res, size);
  for (const { pts } of quays) {
    const inland = landward(pts);
    const tops = pts.map(({ x, z, level }, i) =>
      Math.max(ground(x + inland[i][0] * cell * 1.6, z + inland[i][1] * cell * 1.6), level + 0.8),
    );
    soften(tops, 8).forEach((y, i) => (pts[i].y = y));
  }
  samplesBeside(
    grid,
    quays.map((quay) => quay.pts),
    PROMENADE + cell * 0.8,
  ).forEach(({ line, i, t, land }, k) => {
    if (!land || built[k]) return;
    const top = lerp(quays[line].pts[i].y, quays[line].pts[i + 1].y, t) - PAVING;
    heights[k] = lerp(top, Math.min(heights[k], top), roadway[k]);
  });
  for (const { pts } of quays)
    cutGround(
      cuts,
      grid,
      pts.map(({ x, z, y, level }) => ({ x, z, high: y - PAVING, low: level - BED_DEPTH })),
    );
}
