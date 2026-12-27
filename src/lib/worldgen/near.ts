import type { Point } from '@/lib/polygon';
import { lerp } from '@/lib/utils';

/** A spot on a line, with the unit direction the line runs in. */
export interface Spot {
  x: number;
  z: number;
  dx: number;
  dz: number;
}

export const lengthOf = (pts: Point[]) =>
  pts.reduce(
    (sum, [x, z], i) => (i ? sum + Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]) : 0),
    0,
  );

/** How far a point lies outside the floor of a junction, negative within. Its ring runs clockwise. */
export const pastFloor = (ring: Point[], x: number, z: number) =>
  Math.max(
    ...ring.map(([ax, az], k) => {
      const [bx, bz] = ring[(k + 1) % ring.length];
      return ((bx - ax) * (z - az) - (bz - az) * (x - ax)) / (Math.hypot(bx - ax, bz - az) || 1);
    }),
  );

/** Evenly spread spots along a line, at most `step` apart, corners included. */
export function along(pts: Point[], step: number, closed = false): Spot[] {
  const out: Spot[] = [];
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[(i + 1) % pts.length];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    const steps = Math.ceil(len / step);
    const last = !closed && i === count - 1 ? steps : steps - 1;
    for (let s = 0; s <= last; s++)
      out.push({
        x: lerp(ax, bx, s / steps),
        z: lerp(az, bz, s / steps),
        dx: (bx - ax) / len,
        dz: (bz - az) / len,
      });
  }
  return out;
}

/** The corners of a line that `along` took apart, or of a stretch of it. */
export const cornersOf = (spots: Spot[]): Point[] =>
  spots
    .filter(
      (s, k, all) => !k || k === all.length - 1 || s.dx !== all[k - 1].dx || s.dz !== all[k - 1].dz,
    )
    .map((s) => [s.x, s.z]);

/** Sorts things into squares. The answer finds everything up to `reach` from a point, and a bit more. */
export function scatter<T extends { x: number; z: number }>(things: T[], reach: number) {
  const squares = new Map<string, T[]>();
  for (const thing of things) {
    const key = `${Math.floor(thing.x / reach)},${Math.floor(thing.z / reach)}`;
    const square = squares.get(key);
    if (square) square.push(thing);
    else squares.set(key, [thing]);
  }
  return (x: number, z: number): T[] => {
    const out: T[] = [];
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++)
        out.push(
          ...(squares.get(`${Math.floor(x / reach) + dx},${Math.floor(z / reach) + dz}`) ?? []),
        );
    return out;
  };
}

/** Closes short gaps between marked stretches, then drops stretches that stay short. */
export function tidyRuns(marks: boolean[], gap: number, shortest: number): boolean[] {
  const out = marks.slice();
  for (const [value, limit] of [
    [false, gap],
    [true, shortest],
  ] as const)
    for (let i = 0; i < out.length;) {
      let j = i;
      while (j < out.length && out[j] === out[i]) j++;
      const inside = i > 0 && j < out.length;
      if (out[i] === value && j - i < limit && (value || inside)) out.fill(!value, i, j);
      i = j;
    }
  return out;
}

/** First and last index of every marked stretch. */
export function runsOf(marks: boolean[]): [number, number][] {
  const runs: [number, number][] = [];
  marks.forEach((on, i) => {
    if (!on) return;
    if (i && marks[i - 1]) runs[runs.length - 1][1] = i;
    else runs.push([i, i]);
  });
  return runs;
}

/** Each value averaged with its neighbors, over and over; both ends stay put. */
export function soften(values: number[], rounds: number): number[] {
  let out = values;
  for (let round = 0; round < rounds; round++) {
    const from = out;
    out = from.map((v, i) =>
      i === 0 || i === from.length - 1 ? v : v / 2 + (from[i - 1] + from[i + 1]) / 4,
    );
  }
  return out;
}
