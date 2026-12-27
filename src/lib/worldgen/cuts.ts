/**
 * Places where the ground jumps instead of sloping: quays, and walls beside
 * streets on a hillside. The ground is a grid of samples, so a jump is kept
 * where its line crosses the edges of that grid; whoever draws the ground
 * splits the cells in between into a high and a low part.
 */

import { clamp } from '@/lib/utils';
import type { GroundCut } from '@/types/world';
import { makeSampler } from './heightfield';

export interface Grid {
  heights: Float32Array;
  res: number;
  size: number;
}

/** A point on a line with high ground to the right of it and low ground to the left. */
export interface StepPoint {
  x: number;
  z: number;
  high: number;
  low: number;
}

/** Records where a line crosses the grid. Keys are sample × 2 for an edge along x, plus 1 along z. */
export function cutGround(cuts: Map<number, GroundCut>, grid: Grid, line: StepPoint[]) {
  const { res, size } = grid;
  const toGrid = (v: number) => ((v + size / 2) / size) * (res - 1);
  const add = (gx: number, gz: number, alongZ: number, cut: GroundCut) => {
    if (gx < 0 || gz < 0 || gx + 1 - alongZ >= res || gz + alongZ >= res) return;
    const key = (gz * res + gx) * 2 + alongZ;
    const other = cuts.get(key);
    // Out and back across the same edge is no jump at all; of two walls the higher counts.
    if (other && other.up !== cut.up) cuts.delete(key);
    else if (!other || cut.high - cut.low > other.high - other.low) cuts.set(key, cut);
  };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const [ax, az, bx, bz] = [toGrid(a.x), toGrid(a.z), toGrid(b.x), toGrid(b.z)];
    const step = (u: number) => ({
      high: a.high + (b.high - a.high) * u,
      low: a.low + (b.low - a.low) * u,
    });
    for (let x = Math.floor(Math.min(ax, bx)) + 1; x <= Math.max(ax, bx); x++) {
      const u = (x - ax) / (bx - ax);
      const z = az + (bz - az) * u;
      add(x, Math.floor(z), 1, { t: z - Math.floor(z), up: bx < ax, ...step(u) });
    }
    for (let z = Math.floor(Math.min(az, bz)) + 1; z <= Math.max(az, bz); z++) {
      const u = (z - az) / (bz - az);
      const x = ax + (bx - ax) * u;
      add(Math.floor(x), z, 0, { t: x - Math.floor(x), up: bz > az, ...step(u) });
    }
  }
}

/** The corners of a cell from its first sample on, counter-clockwise from above, and the edges between. */
const around = (k: number, res: number) => ({
  corners: [k, k + res, k + res + 1, k + 1],
  edges: [k * 2 + 1, (k + res) * 2, (k + 1) * 2 + 1, k * 2],
});

/**
 * The high and the low part of a cell with a jump running through it, or null
 * when it stays whole. Corners are sample numbers; `~key` is the point on a cut
 * edge. Both parts run counter-clockwise seen from above.
 */
export function splitCell(
  cuts: Map<number, GroundCut>,
  res: number,
  k: number,
): { high: number[]; low: number[] } | null {
  const { corners, edges } = around(k, res);
  const at = [0, 1, 2, 3].filter((i) => cuts.has(edges[i]));
  if (at.length !== 2) return null;
  // The last two edges are walked against the direction they are stored in.
  const highBefore = at.map((i) => cuts.get(edges[i])!.up === i < 2);
  if (highBefore[0] === highBefore[1]) return null;
  const part = (from: number, to: number) => {
    const out = [~edges[at[from]]];
    for (let i = at[from] + 1; i <= at[to] + (to > from ? 0 : 4); i++) out.push(corners[i % 4]);
    return [...out, ~edges[at[to]]];
  };
  const [between, rest] = [part(0, 1), part(1, 0)];
  return highBefore[1] ? { high: between, low: rest } : { high: rest, low: between };
}

/**
 * The height of the ground as it is drawn, at the moment of asking: level up to
 * a jump and down behind it, where the grid alone would average across.
 */
export function steppedSampler(grid: Grid, cuts: Map<number, GroundCut>) {
  const { heights, res, size } = grid;
  const smooth = makeSampler(heights, res, size);
  const toGrid = (v: number) => clamp(((v + size / 2) / size) * (res - 1), 0, res - 1.001);
  return (x: number, z: number): number => {
    if (!cuts.size) return smooth(x, z);
    const [px, pz] = [toGrid(x), toGrid(z)];
    const [gx, gz] = [Math.floor(px), Math.floor(pz)];
    const k = gz * res + gx;
    if (![k * 2, k * 2 + 1, (k + res) * 2, k * 2 + 3].some((edge) => cuts.has(edge)))
      return smooth(x, z);
    const split = splitCell(cuts, res, k);
    for (const part of split ? [split.high, split.low] : []) {
      const corners = part.map((id) => {
        const cut = id < 0 ? cuts.get(~id)! : null;
        const at = cut ? ~id >> 1 : id;
        const [t, alongZ] = [cut?.t ?? 0, ~id & 1];
        return {
          x: (at % res) + (alongZ ? 0 : t) - px,
          z: Math.floor(at / res) + (alongZ ? t : 0) - pz,
          y: cut ? (part === split!.high ? cut.high : cut.low) : heights[at],
        };
      });
      // The same triangles the ground is drawn with.
      for (let n = 1; n + 1 < corners.length; n++) {
        const [a, b, c] = [corners[0], corners[n], corners[n + 1]];
        const [wa, wb, wc] = [b.x * c.z - b.z * c.x, c.x * a.z - c.z * a.x, a.x * b.z - a.z * b.x];
        const sum = wa + wb + wc;
        if (Math.abs(sum) < 1e-9 || Math.min(wa / sum, wb / sum, wc / sum) < -1e-6) continue;
        return (a.y * wa + b.y * wb + c.y * wc) / sum;
      }
    }
    return smooth(x, z);
  };
}

/** Where a line ends inside a cell the ground cannot be split, so its last crossing closes up. */
export function closeCuts(cuts: Map<number, GroundCut>, { heights, res }: Grid) {
  const whole = (gx: number, gz: number) =>
    gx < 0 || gz < 0 || gx >= res - 1 || gz >= res - 1 || !splitCell(cuts, res, gz * res + gx);
  cuts.forEach((cut, key) => {
    const k = key >> 1;
    const alongZ = key & 1;
    const [gx, gz] = [k % res, Math.floor(k / res)];
    if (!whole(gx, gz) && !whole(gx - alongZ, gz - 1 + alongZ)) return;
    const [a, b] = [heights[k], heights[k + (alongZ ? res : 1)]];
    cut.high = cut.low = a + (b - a) * cut.t;
  });
}
