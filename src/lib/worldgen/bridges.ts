/**
 * Bridge span geometry: real bridges cross water in a straight line between
 * their abutments, with a level (or evenly graded) deck — they don't follow
 * the drowned road's curve or dip toward the middle of the lake.
 */

import type { Point } from '@/lib/polygon';
import { clamp } from '@/lib/utils';
import type { RoadJunction, RoadPolyline } from '@/types/world';
import { along, cornersOf, lengthOf, runsOf, type Spot } from './near';

type Sampler = (x: number, z: number) => number;

/** Deck height above the water surface for road spans over water. */
export const BRIDGE_FREEBOARD = 1.1;
/** How steeply streets climb to a bridge, and paths, which take the stairs. */
export const CLIMB = 0.07;
export const PATH_CLIMB = 0.5;
/** From surface to surface where a bridge passes over a street, and over a path. */
const CLEARANCE = 5.2;
const PATH_CLEARANCE = 3.4;
/** The deepest a street is dug to pass under a bridge. */
const DEEPEST_CUT = 3.4;
/** Ground this far below the surface is under water, not a wet bank. */
const DROWNED = 0.2;

export const climbOf = (line: { foot?: boolean }) => (line.foot ? PATH_CLIMB : CLIMB);

/**
 * Maps mark every bridge, and most of them only carry a street from bank to
 * bank: those run on like any street. Where something passes below, the bridge
 * rises as far as its ramps allow. The street below is dug in for the rest, though
 * never for a footbridge.
 */
export function settleBridges(
  lines: RoadPolyline[],
  heightAt: Sampler,
  waterAt: Sampler,
  size: number,
) {
  const layers = new Map(
    lines.filter((line) => line.deck !== undefined).map((line) => [line, line.deck!]),
  );
  const decks = Array.from(layers.keys()).sort((a, b) => a.deck! - b.deck!);
  const ends = ({ pts }: RoadPolyline) => [pts[0], pts[pts.length - 1]];
  const key = ([x, z]: Point) => `${x.toFixed(2)},${z.toFixed(2)}`;
  const grounded = new Set(
    lines.filter((line) => !line.foot && !layers.has(line)).flatMap((line) => line.pts.map(key)),
  );
  const joints = new Map<string, RoadPolyline[]>();
  for (const line of decks)
    if (!line.foot)
      for (const end of ends(line))
        if (!grounded.has(key(end))) joints.set(key(end), [...(joints.get(key(end)) ?? []), line]);
  /** How far a ramp may run past an end of a bridge: on over the next one, or off the map. */
  const beyond = (line: RoadPolyline, end: Point, seen: RoadPolyline[] = []): number => {
    if (Math.max(Math.abs(end[0]), Math.abs(end[1])) > size / 2 - 2) return Infinity;
    const next = (joints.get(key(end)) ?? []).filter((o) => o !== line && !seen.includes(o));
    return next.length
      ? Math.min(
          ...next.map((o) => {
            const [head, tail] = ends(o);
            return (
              lengthOf(o.pts) + beyond(o, key(head) === key(end) ? tail : head, [...seen, line])
            );
          }),
        )
      : 0;
  };
  const surface = (x: number, z: number) =>
    Math.max(heightAt(x, z), waterAt(x, z) + BRIDGE_FREEBOARD);

  const rise = new Map<RoadPolyline, number>();
  for (const line of decks) {
    const { pts } = line;
    const total = lengthOf(pts);
    const [from, to] = ends(line).map(([x, z]) => surface(x, z));
    const [before, after] = ends(line).map((end) => beyond(line, end));
    for (const other of lines) {
      if (other === line || (layers.get(other) ?? 0) >= layers.get(line)!) continue;
      for (const { x, z, s } of crossings(pts, other.pts)) {
        const below = surface(x, z);
        const room = (other.foot ? PATH_CLEARANCE : CLEARANCE) + (rise.get(other) ?? 0);
        const missing = below + room - (from + ((to - from) * s) / total);
        const ramp = climbOf(line) * Math.min(before + s, total - s + after);
        const lift = clamp(missing, 0, ramp);
        rise.set(line, Math.max(rise.get(line) ?? 0, lift));
        const cut = Math.min(missing - lift, DEEPEST_CUT, below - waterAt(x, z) - 0.8);
        if (!line.foot && !layers.has(other) && cut > 0.3)
          (other.dips ??= []).push([x, z, below - cut]);
      }
    }
  }
  // Bridges in a row stay up together.
  for (let changed = true; changed;) {
    changed = false;
    joints.forEach((row) => {
      const highest = Math.max(...row.map((line) => rise.get(line) ?? -1));
      for (const line of row)
        if (highest > (rise.get(line) ?? -1)) {
          rise.set(line, highest);
          changed = true;
        }
    });
  }
  for (const line of decks) {
    delete line.deck;
    if (rise.has(line)) line.deck = rise.get(line);
  }
}

/** Where one line passes over another without sharing a point, `s` along the first. */
function crossings(pts: Point[], other: Point[]): { x: number; z: number; s: number }[] {
  const out: { x: number; z: number; s: number }[] = [];
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1];
    const [dx, dz] = [pts[i][0] - ax, pts[i][1] - az];
    const length = Math.hypot(dx, dz);
    for (let j = 1; j < other.length; j++) {
      const [cx, cz] = other[j - 1];
      const [ex, ez] = [other[j][0] - cx, other[j][1] - cz];
      const across = dx * ez - dz * ex;
      if (Math.abs(across) < 1e-9) continue;
      const t = ((cx - ax) * ez - (cz - az) * ex) / across;
      const u = ((cx - ax) * dz - (cz - az) * dx) / across;
      if (t > 1e-4 && t < 1 - 1e-4 && u >= 0 && u <= 1)
        out.push({ x: ax + dx * t, z: az + dz * t, s: s + length * t });
    }
    s += length;
  }
  return out;
}

/** Invented streets cross water up to this wide, and only this far from the next bridge. */
const WIDEST_WATER = 60;
const BRIDGES_APART = 24;
/** Elsewhere they end on ground this high above it, or at a crossing this close to that spot. */
const DRY_END = 0.8;
const STUB = 16;
/** Sidewalks are dry there, too: from the edge of the street to the back of its curb and walk. */
const BESIDE = 2.5;

/**
 * Invented streets are laid out without a look at the land. Where they run into
 * water the shortest crossings become bridges, and the others end at the shore.
 */
export function stopAtShores(
  lines: RoadPolyline[],
  heightAt: Sampler,
  waterLevel: number,
): RoadPolyline[] {
  const above = ({ x, z }: { x: number; z: number }) => heightAt(x, z) - waterLevel;
  /** The first spot fit for a dead end: the whole street stands dry there, or at least its middle. */
  const landing = (land: Spot[], width: number) => {
    const middle = land.findIndex((spot) => above(spot) > DRY_END);
    const across = width / 2 + BESIDE;
    const whole = land.findIndex(
      ({ x, z, dx, dz }, k) =>
        k >= middle &&
        [-across, 0, across].every((o) => above({ x: x - dz * o, z: z + dx * o }) > DRY_END),
    );
    return middle >= 0 && whole >= 0 && (whole - middle) * 2 < STUB ? whole : middle;
  };
  const ways = lines.map((line) => {
    const spots = along(line.pts, 2);
    const wet = spots.map((spot) => above(spot) < -DROWNED);
    const [head, tail] = [spots[0], spots[spots.length - 1]];
    // A ring starts where it comes ashore, so none of its bridges is cut in two.
    const ashore = wet.findIndex((w, k) => !w && wet[k - 1]);
    if (ashore < 0 || Math.hypot(head.x - tail.x, head.z - tail.z) > 0.01)
      return { line, spots, wet };
    const turned = <T>(all: T[]) => all.slice(ashore).concat(all.slice(1, ashore + 1));
    return { line, spots: turned(spots), wet: turned(wet) };
  });
  const straits = ways.flatMap((way) =>
    runsOf(way.wet).map(([from, to]) => {
      const over = way.spots.slice(from, to + 1);
      const lands = from > 0 && to < way.spots.length - 1;
      return { way, from, to, over, width: lands ? lengthOf(cornersOf(over)) : Infinity };
    }),
  );
  const bridges: Spot[] = [];
  for (const { way, from, to, over, width } of straits.sort((a, b) => a.width - b.width)) {
    const crowded = over.some((p) =>
      bridges.some((q) => Math.hypot(p.x - q.x, p.z - q.z) < BRIDGES_APART),
    );
    if (width > WIDEST_WATER || crowded) continue;
    bridges.push(...over);
    way.wet.fill(false, from, to + 1);
  }
  // From one shore to the other, each with the spots where it is dry enough to end.
  const pieces = ways.flatMap(({ line, spots, wet }) => {
    if (!wet.includes(true)) return [{ line, dry: [0, Infinity] }];
    return runsOf(wet.map((w) => !w)).flatMap(([from, to]) => {
      const land = spots.slice(from, to + 1);
      const first = landing(land, line.width);
      if (first < 0) return [];
      const last = land.length - 1 - landing(land.slice().reverse(), line.width);
      const until = (k: number) => lengthOf(cornersOf(land.slice(0, k + 1)));
      return [
        {
          line: { ...line, pts: cornersOf(land) },
          dry: [from > 0 ? until(first) : 0, to < spots.length - 1 ? until(last) : Infinity],
        },
      ];
    });
  });
  return pieces
    .map(({ line, dry: [first, last] }): RoadPolyline => {
      if (!first && last === Infinity) return line;
      const met = pieces.flatMap((other) =>
        other.line === line ? [] : crossings(line.pts, other.line.pts).map(({ s }) => s),
      );
      const from = first && Math.min(...met.filter((s) => s < first + STUB));
      const to = Math.max(...met.filter((s) => s > last - STUB));
      const pts = between(line.pts, from === Infinity ? first : from, to === -Infinity ? last : to);
      return { ...line, pts };
    })
    .filter((line) => lengthOf(line.pts) > STUB);
}

/** The stretch of a line from one distance along it to another. */
function between(pts: Point[], from: number, to: number): Point[] {
  const out: Point[] = [];
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const [[ax, az], [bx, bz]] = [pts[i - 1], pts[i]];
    const length = Math.hypot(bx - ax, bz - az);
    const [t0, t1] = [(from - s) / length, (to - s) / length];
    s += length;
    if (t0 >= 1 || t1 <= 0) continue;
    const at = (t: number): Point => [ax + (bx - ax) * t, az + (bz - az) * t];
    if (!out.length) out.push(at(clamp(t0, 0, 1)));
    out.push(at(clamp(t1, 0, 1)));
  }
  return out;
}

/** How far back from the water the top of a steep bank is looked for, and what counts as steep. */
export const BANK = 6;
const STEEP = 0.25;

/** Climbs the bank from its first dry spot, `shore`, one step `by` the other. `s` is the way along. */
function topOfBank(ground: number[], wet: boolean[], s: number[], shore: number, by: 1 | -1) {
  let k = shore;
  for (let next = shore + by; k in ground && next in ground && !wet[next]; next += by) {
    const steep = ground[next] - ground[k] > STEEP * Math.abs(s[next] - s[k]);
    if (!steep || Math.abs(s[next] - s[shore]) > BANK) break;
    k = next;
  }
  return k;
}

/**
 * The stretches of a street that lead over water, from the top of one bank to
 * the top of the other: the first and last spot on firm ground, one past the
 * end of the street where it stops over the water. `s` is the way along it.
 */
export function waterSpans(ground: number[], wet: boolean[], s: number[]): [number, number][] {
  return runsOf(wet).map(([first, last]) => [
    topOfBank(ground, wet, s, first - 1, -1),
    topOfBank(ground, wet, s, last + 1, 1),
  ]);
}

/**
 * How high streets meet over water, or on the bank where a bridge starts. Such a
 * meeting point hangs between the banks its streets lead to, and the closest bank
 * counts most. Undefined for all others.
 */
export function levelsOverWater(
  lines: RoadPolyline[],
  junctions: RoadJunction[],
  heightAt: Sampler,
  waterAt: Sampler,
): (number | undefined)[] {
  const drowned = (x: number, z: number) => heightAt(x, z) < waterAt(x, z) - DROWNED;
  const levels: (number | undefined)[] = junctions.map(() => undefined);
  const startOf = ({ ribbon, head }: { ribbon: number; head: boolean }) => {
    const { pts } = lines[ribbon];
    return pts[head ? 0 : pts.length - 1];
  };
  const hanging = junctions.flatMap(({ x, z, arms = [] }, i) =>
    drowned(x, z) || arms.some((arm) => drowned(...startOf(arm))) ? [i] : [],
  );
  const meeting = new Map<string, number>();
  junctions.forEach(({ arms }, i) =>
    arms?.forEach(({ ribbon, head }) => meeting.set(`${ribbon}:${head}`, i)),
  );
  const ways = hanging.map((i) =>
    (junctions[i].arms ?? []).map(({ ribbon, head }) => {
      const { pts } = lines[ribbon];
      const spots = along(head ? pts : pts.slice().reverse(), 2);
      const ground = spots.map(({ x, z }) => heightAt(x, z));
      const wet = spots.map(({ x, z }) => drowned(x, z));
      const s = [Math.hypot(spots[0].x - junctions[i].x, spots[0].z - junctions[i].z)];
      for (let k = 1; k < spots.length; k++)
        s.push(s[k - 1] + Math.hypot(spots[k].x - spots[k - 1].x, spots[k].z - spots[k - 1].z));
      const shore = wet.indexOf(false);
      const bank = topOfBank(ground, wet, s, shore, 1);
      return shore >= 0
        ? { level: ground[bank], far: s[bank] + 1 }
        : { next: meeting.get(`${ribbon}:${!head}`), far: s[s.length - 1] + 1 };
    }),
  );
  for (let round = 0; round < 40; round++)
    hanging.forEach((i, h) => {
      let [sum, weight] = [0, 0];
      for (const { level, next, far } of ways[h]) {
        const known = level ?? (next === undefined ? undefined : levels[next]);
        if (known === undefined) continue;
        sum += known / far;
        weight += 1 / far;
      }
      if (weight) levels[i] = sum / weight;
    });
  for (const i of hanging) {
    const floor = waterAt(junctions[i].x, junctions[i].z) + BRIDGE_FREEBOARD;
    levels[i] = Math.max(levels[i] ?? floor, floor);
  }
  return levels;
}

/**
 * Snaps every stretch over water onto the straight chord between its two banks
 * and returns a per-sample deck height for it: linear between the banks and
 * never below `waterLevel + freeboard`. Samples outside get null (the deck
 * follows terrain there).
 *
 * `samples` is modified in place; call before computing ribbon offsets. `ends`
 * are the levels of the places it starts and stops at, where those hang over water.
 */
export function straightenWaterSpans(
  samples: [number, number][],
  heightAt: Sampler,
  waterLevel: number | Sampler,
  freeboard: number,
  ends: [number?, number?] = [],
): (number | null)[] {
  const n = samples.length;
  const deck: (number | null)[] = new Array(n).fill(null);
  const levelAt = typeof waterLevel === 'number' ? () => waterLevel : waterLevel;
  const ground = samples.map(([x, z]) => heightAt(x, z));
  const level = samples.map(([x, z]) => levelAt(x, z));
  // Resampled bends have uneven spacing: project using original arc length.
  const s = [0];
  for (let k = 1; k < n; k++)
    s.push(
      s[k - 1] + Math.hypot(samples[k][0] - samples[k - 1][0], samples[k][1] - samples[k - 1][1]),
    );
  const wet = ground.map((h, k) => h < level[k] - DROWNED);
  for (const [from, to] of waterSpans(ground, wet, s)) {
    // Clear the highest water under the span.
    const floor = Math.max(...level.slice(from + 1, to)) + freeboard;
    // A street that ends over the water is pinned there by the network, so
    // its end anchors the chord just as well as a shore would.
    const [a, b] = [Math.max(0, from), Math.min(n - 1, to)];
    const [[ax, az], [bx, bz]] = [samples[a], samples[b]];
    const da = Math.max(from < 0 ? (ends[0] ?? ground[a]) : ground[a], floor);
    const db = Math.max(to >= n ? (ends[1] ?? ground[b]) : ground[b], floor);
    for (let k = from + 1; k < to; k++) {
      const t = b > a ? (s[k] - s[a]) / (s[b] - s[a] || 1) : 0;
      samples[k] = [ax + (bx - ax) * t, az + (bz - az) * t];
      deck[k] = Math.max(da + (db - da) * t, floor);
    }
  }
  // Where the bridge starts right at an end, the rest of the bank is bridged too.
  ends.forEach((end, tail) => {
    const [first, by] = tail ? ([n - 1, -1] as const) : ([0, 1] as const);
    if (end === undefined || wet[first]) return;
    const bank = topOfBank(ground, wet, s, first, by);
    for (let k = first; k !== bank; k += by) {
      const t = (s[k] - s[first]) / (s[bank] - s[first] || 1);
      deck[k] = Math.max(end + (ground[bank] - end) * t, ground[k]);
    }
  });
  return deck;
}
