/**
 * Geometry of building outlines: closed rings of [x, z] points without a closing
 * point. Walls run left to right as seen from outside the building, so outer
 * rings have a negative area and holes a positive one, and "inwards" means into
 * the building for both.
 */

export type Point = [number, number];

/** Signed: positive when the ring turns from +x towards +z. */
export function ringArea(ring: Point[]): number {
  let sum = 0;
  ring.forEach(([ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    sum += ax * bz - bx * az;
  });
  return sum / 2;
}

/** The ring in the order its walls should run. */
export const wound = (ring: Point[], hole = false): Point[] =>
  ringArea(ring) > 0 === hole ? ring : ring.slice().reverse();

/** Even-odd test, so rings inside rings count as holes. */
export function insideRings(x: number, z: number, rings: Point[][]): boolean {
  let hit = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, az] = ring[i];
      const [bx, bz] = ring[j];
      if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) hit = !hit;
    }
  return hit;
}

/** Where each corner goes, per unit, when every wall moves inwards at the same speed. */
function inwards(ring: Point[]): Point[] {
  const normals = ring.map(([ax, az], i): Point => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    const len = Math.hypot(bx - ax, bz - az) || 1;
    return [(bz - az) / len, (ax - bx) / len];
  });
  return ring.map((_, i): Point => {
    const [px, pz] = normals[(i + ring.length - 1) % ring.length];
    const [qx, qz] = normals[i];
    // Needle-sharp corners would shoot across the whole roof.
    const k = 1 / Math.max(0.25, 1 + px * qx + pz * qz);
    return [(px + qx) * k, (pz + qz) * k];
  });
}

/** Share of its length each wall loses per unit its corners move; negative where it grows. */
const losses = (ring: Point[], move: Point[]) =>
  ring.map(([ax, az], i) => {
    const j = (i + 1) % ring.length;
    const [dx, dz] = [ring[j][0] - ax, ring[j][1] - az];
    return (
      -((move[j][0] - move[i][0]) * dx + (move[j][1] - move[i][1]) * dz) / (dx * dx + dz * dz || 1)
    );
  });

/** The outline with every wall moved inwards, or outwards when `by` is negative. */
export function offsetRing(ring: Point[], by: number): Point[] {
  const step = inwards(ring);
  // A wall too short for the move would come out backwards: its corners stop where they meet.
  const most = losses(ring, step).map((loss) => 1 / Math.max(1e-9, loss * Math.sign(by)));
  return ring.map(([x, z], i): Point => {
    const last = most[(i + ring.length - 1) % ring.length];
    const go = Math.sign(by) * Math.min(Math.abs(by), most[i], last);
    return [x + step[i][0] * go, z + step[i][1] * go];
  });
}

/** Which side of the line from a to b a point lies on: negative inside an outer ring. */
export const side = (a: Point, b: Point, p: Point) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

/** Whether an outline runs through itself. */
export function crossesItself(ring: Point[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b, c, d] = [ring[i], ring[i + 1], ring[j], ring[(j + 1) % n]];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  return false;
}

/** Drops corners that have met or no longer turn. */
function tidy(ring: Point[]): Point[] {
  const gap = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const apart = ring.filter((p, i) => gap(p, ring[(i + ring.length - 1) % ring.length]) > 0.02);
  const out = apart.filter((p, i) => {
    const a = apart[(i + apart.length - 1) % apart.length];
    const b = apart[(i + 1) % apart.length];
    return Math.abs(side(a, b, p)) > 0.01 * gap(a, b);
  });
  return out.length > 2 && Math.abs(ringArea(out)) > 0.2 ? out : [];
}

/** One stretch of roof: every wall line at distance `s0` from the eaves and again at `s1`. */
export interface Band {
  from: Point[];
  to: Point[];
  s0: number;
  s1: number;
}

/**
 * Shrinks an outline the way the slopes of a hipped roof rise from its walls.
 * Walls that shrink to nothing drop out on the way. `rest` is what is left in
 * the middle: nothing when the slopes meet in a ridge.
 *
 * shortcut: where a slope runs into one across from it the roof stops there and
 * stays flat on top; splitting the outline would carry both halves on to a ridge.
 */
export function shrinkRing(ring: Point[], depth: number): { bands: Band[]; rest: Point[] } {
  const bands: Band[] = [];
  let from = ring;
  let s = 0;
  while (depth - s > 1e-3 && from.length > 2 && bands.length <= ring.length) {
    const start = from;
    const move = inwards(start);
    let step = depth - s;
    for (const loss of losses(start, move)) if (loss > 1e-6) step = Math.min(step, 1 / loss);
    const at = (t: number) =>
      start.map(([x, z], i): Point => [x + move[i][0] * t, z + move[i][1] * t]);
    let met = false;
    if (crossesItself(at(step * 0.999))) {
      met = true;
      let low = 0;
      for (let k = 0, high = step; k < 10; k++) {
        const mid = (low + high) / 2;
        if (crossesItself(at(mid))) high = mid;
        else low = mid;
      }
      step = low;
    }
    const to = at(step);
    if (step > 1e-3) bands.push({ from: start, to, s0: s, s1: s + step });
    s += step;
    from = tidy(to);
    if (met) break;
  }
  return { bands, rest: from };
}
