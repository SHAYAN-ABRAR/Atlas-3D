/**
 * Turns the street pixels of a map into centerlines that meet in shared
 * points. The mask is thinned to a skeleton, the skeleton becomes a graph, and
 * the graph is cleaned: stubs go, the two halves of a wide crossing become one
 * junction, and streets run on underneath the names printed over them.
 */

import { depthsOf } from './map-inks';
import type { Point } from './polygon';
import { thin } from './worldgen/roads';

export interface Street {
  pts: Point[];
  width: number;
}

interface Edge {
  a: number;
  b: number;
  /** Runs from node a to node b, both included. */
  pts: Point[];
}

/** Longest name or symbol a street is followed under, in pixels. */
const LONGEST_NAME = 110;
/** Breaks this short are closed whatever lies in them. */
const BREAK = 14;

/**
 * `road` marks the street pixels of a square picture, `blank` the ones covered
 * by letters and symbols. Widths and points come back in pixels.
 */
export function traceStreets(road: Uint8Array, blank: Uint8Array, side: number): Street[] {
  const mask = tidy(road, side);
  const depth = depthsOf(mask, side);
  const skeleton = mask.slice();
  thin(skeleton, side, side);
  // Thinning leaves the outermost pixels alone.
  for (let k = 0; k < side; k++)
    for (const i of [k, k * side, k * side + side - 1, (side - 1) * side + k]) skeleton[i] = 0;
  const { nodes, edges } = graphOf(skeleton, side);
  const widthAt = ([x, z]: Point) => {
    let deepest = 0;
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const i = clampTo(z + dz, side) * side + clampTo(x + dx, side);
        if (mask[i]) deepest = Math.max(deepest, depth[i]);
      }
    return deepest * 2;
  };
  const graph = { nodes, edges, widthAt, side };
  clean(graph);
  bridgeGaps(graph, (x, z) => {
    const i = clampTo(z, side) * side + clampTo(x, side);
    return blank[i] === 1 || mask[i] === 1;
  });
  clean(graph);
  reachBorder(graph);
  settleNodes(graph);
  return withoutScraps(graph).map(({ pts }) => {
    const widths = pts.map(widthAt).filter((w) => w > 0);
    widths.sort((a, b) => a - b);
    const width = widths[Math.floor(widths.length * 0.45)] ?? 4;
    // The edges of a wide street are ragged with symbols, so its line is evened out over more of it.
    return {
      pts: simplify(evenOut(pts, Math.max(6, width * 0.7)), Math.max(0.9, width * 0.07)),
      width,
    };
  });
}

interface Graph {
  nodes: Point[];
  edges: Edge[];
  widthAt: (p: Point) => number;
  side: number;
}

const clampTo = (v: number, side: number) => Math.max(0, Math.min(side - 1, Math.round(v)));
const apart = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const lengthOf = (pts: Point[]) =>
  pts.reduce((sum, p, i) => (i ? sum + apart(pts[i - 1], p) : 0), 0);

/** Straightens ragged edges and closes the holes letters leave inside a street. */
function tidy(road: Uint8Array, side: number): Uint8Array {
  let mask = road;
  for (let round = 0; round < 2; round++) {
    const next = mask.slice();
    for (let z = 1; z < side - 1; z++)
      for (let x = 1; x < side - 1; x++) {
        const i = z * side + x;
        const around =
          mask[i - 1] +
          mask[i + 1] +
          mask[i - side] +
          mask[i + side] +
          mask[i - side - 1] +
          mask[i - side + 1] +
          mask[i + side - 1] +
          mask[i + side + 1];
        if (around >= 5) next[i] = 1;
        else if (around <= 2) next[i] = 0;
      }
    mask = next;
  }
  const seen = new Uint8Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] || seen[start]) continue;
    const hole = [start];
    seen[start] = 1;
    let open = false;
    for (let head = 0; head < hole.length; head++) {
      const i = hole[head];
      const x = i % side;
      if (x === 0 || x === side - 1 || i < side || i >= mask.length - side) {
        open = true;
        continue;
      }
      for (const j of [i - 1, i + 1, i - side, i + side])
        if (!mask[j] && !seen[j]) {
          seen[j] = 1;
          hole.push(j);
        }
    }
    if (!open && hole.length < 40) for (const i of hole) mask[i] = 1;
  }
  return mask;
}

/** Junctions and ends of a skeleton one pixel wide, with the lines between them. */
function graphOf(skeleton: Uint8Array, side: number): { nodes: Point[]; edges: Edge[] } {
  // Straight neighbors first, so lines do not cut the corners of their own steps.
  const steps = [1, side, -1, -side, 1 + side, side - 1, -1 - side, 1 - side];
  const nodeOf = new Int32Array(skeleton.length).fill(-1);
  // Steps of a slanted line count too; the points they make join two arms and are cleaned away.
  const isNode = (i: number) => steps.reduce((sum, by) => sum + skeleton[i + by], 0) !== 2;
  const place = (i: number): Point => [(i % side) + 0.5, Math.floor(i / side) + 0.5];
  const nodes: Point[] = [];
  const members: number[][] = [];
  const found: number[] = [];
  for (let i = 0; i < skeleton.length; i++) if (skeleton[i] && isNode(i)) found.push(i);
  const marked = new Set(found);
  const addNode = (start: number) => {
    const cluster = [start];
    nodeOf[start] = nodes.length;
    for (let head = 0; head < cluster.length; head++)
      for (const by of steps) {
        const j = cluster[head] + by;
        if (!marked.has(j) || nodeOf[j] >= 0) continue;
        nodeOf[j] = nodes.length;
        cluster.push(j);
      }
    const at = cluster.map(place);
    nodes.push([
      at.reduce((sum, p) => sum + p[0], 0) / at.length,
      at.reduce((sum, p) => sum + p[1], 0) / at.length,
    ]);
    members.push(cluster);
  };
  for (const i of found) if (nodeOf[i] < 0) addNode(i);

  const edges: Edge[] = [];
  const used = new Uint8Array(skeleton.length);
  const follow = (from: number) => {
    for (const member of members[from])
      for (const by of steps) {
        let at = member + by;
        if (!skeleton[at] || nodeOf[at] >= 0 || used[at]) continue;
        const pts: Point[] = [nodes[from]];
        let to = -1;
        for (let previous = member; ;) {
          used[at] = 1;
          pts.push(place(at));
          const ways = steps.map((step) => at + step).filter((j) => skeleton[j] && j !== previous);
          const end = ways.find((j) => nodeOf[j] >= 0 && (pts.length > 2 || nodeOf[j] !== from));
          if (end !== undefined) {
            to = nodeOf[end];
            break;
          }
          const next = ways.find((j) => !used[j] && nodeOf[j] < 0);
          if (next === undefined) break;
          previous = at;
          at = next;
        }
        if (to < 0) {
          to = nodes.length;
          nodes.push(place(at));
          members.push([at]);
          nodeOf[at] = to;
          pts.pop();
        }
        pts.push(nodes[to]);
        edges.push({ a: from, b: to, pts });
      }
  };
  for (let n = 0; n < members.length; n++) follow(n);
  // Loops without any junction start anywhere.
  for (let i = 0; i < skeleton.length; i++)
    if (skeleton[i] && !used[i] && nodeOf[i] < 0) {
      addNode(i);
      follow(nodes.length - 1);
    }
  return { nodes, edges };
}

/** Edges at each node; one that starts and ends there counts twice. */
function armsOf({ nodes, edges }: Graph): Edge[][] {
  const arms: Edge[][] = nodes.map(() => []);
  for (const edge of edges) {
    arms[edge.a].push(edge);
    arms[edge.b].push(edge);
  }
  return arms;
}

/** Drops stubs, folds the parts of one junction together, joins what no longer branches. */
function clean(graph: Graph) {
  const { nodes, widthAt, side } = graph;
  const remove = (edge: Edge) => {
    graph.edges = graph.edges.filter((e) => e !== edge);
  };
  const nearBorder = ([x, z]: Point) => Math.min(x, z, side - x, side - z) < 4;
  for (let changed = true; changed;) {
    changed = false;
    let arms = armsOf(graph);
    for (const edge of graph.edges.slice()) {
      if (!graph.edges.includes(edge)) continue;
      const [ends, far] = [arms[edge.a].length, arms[edge.b].length];
      const length = lengthOf(edge.pts);
      const free = ends === 1 ? edge.a : far === 1 ? edge.b : -1;
      const root = free === edge.a ? edge.b : edge.a;
      if (free >= 0 && arms[root].length > 2 && !nearBorder(nodes[free])) {
        if (length > widthAt(nodes[root]) * 0.9 + 5) continue;
        remove(edge);
      } else if (edge.a !== edge.b && ends > 2 && far > 2) {
        if (length > Math.max(widthAt(nodes[edge.a]), widthAt(nodes[edge.b])) * 1.5) continue;
        const [keep, gone] = [edge.a, edge.b];
        nodes[keep] = [
          (nodes[keep][0] + nodes[gone][0]) / 2,
          (nodes[keep][1] + nodes[gone][1]) / 2,
        ];
        remove(edge);
        for (const e of graph.edges) {
          if (e.a === gone) e.a = keep;
          if (e.b === gone) e.b = keep;
          if (e.a === keep) e.pts[0] = nodes[keep];
          if (e.b === keep) e.pts[e.pts.length - 1] = nodes[keep];
        }
      } else if (edge.a === edge.b && length < widthAt(nodes[edge.a]) * 3) remove(edge);
      else continue;
      changed = true;
      arms = armsOf(graph);
    }
    for (let n = 0; n < nodes.length; n++) {
      const [first, second] = arms[n];
      if (arms[n].length !== 2 || first === second) continue;
      const before = first.b === n ? first.pts : first.pts.slice().reverse();
      const after = second.a === n ? second.pts : second.pts.slice().reverse();
      const joined: Edge = {
        a: first.b === n ? first.a : first.b,
        b: second.a === n ? second.b : second.a,
        pts: before.slice(0, -1).concat(after.slice(1)),
      };
      graph.edges = graph.edges.filter((e) => e !== first && e !== second).concat(joined);
      arms = armsOf(graph);
      changed = true;
    }
  }
}

/** Unit vector out of a dead end, measured over its last stretch. */
function headingOf({ nodes }: Graph, node: number, edge: Edge): Point {
  const pts = edge.b === node ? edge.pts : edge.pts.slice().reverse();
  const end = nodes[node];
  let i = pts.length - 1;
  while (i > 0 && apart(pts[i], end) < 24) i--;
  const far = apart(pts[i], end) || 1;
  return [(end[0] - pts[i][0]) / far, (end[1] - pts[i][1]) / far];
}

/** Streets run on under names and symbols: dead ends that face each other are joined. */
function bridgeGaps(graph: Graph, passable: (x: number, z: number) => boolean) {
  const { nodes } = graph;
  const covered = (a: Point, b: Point) => {
    const steps = Math.ceil(apart(a, b));
    let hits = 0;
    for (let k = 1; k < steps; k++)
      if (passable(a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps)) hits++;
    return hits / Math.max(1, steps - 1);
  };
  const deadEnds = () => {
    const arms = armsOf(graph);
    return nodes.flatMap((_, n) =>
      arms[n].length === 1 && arms[n][0].a !== arms[n][0].b
        ? [{ n, heading: headingOf(graph, n, arms[n][0]) }]
        : [],
    );
  };

  const ends = deadEnds();
  const pairs: { a: number; b: number; gap: number }[] = [];
  ends.forEach((one, i) => {
    for (const other of ends.slice(i + 1)) {
      const [p, q] = [nodes[one.n], nodes[other.n]];
      const gap = apart(p, q);
      if (gap > LONGEST_NAME || gap < 0.5) continue;
      const [dx, dz] = [(q[0] - p[0]) / gap, (q[1] - p[1]) / gap];
      const facing = Math.min(
        one.heading[0] * dx + one.heading[1] * dz,
        -other.heading[0] * dx - other.heading[1] * dz,
      );
      if (facing < (gap < BREAK ? 0.75 : 0.94)) continue;
      if (gap > BREAK && covered(p, q) < 0.5) continue;
      pairs.push({ a: one.n, b: other.n, gap });
    }
  });
  const joined = new Set<number>();
  for (const { a, b } of pairs.sort((x, y) => x.gap - y.gap)) {
    if (joined.has(a) || joined.has(b)) continue;
    joined.add(a).add(b);
    graph.edges.push({ a, b, pts: [nodes[a], nodes[b]] });
  }

  // A side street may end at the name printed along the street it leads to.
  for (const { n, heading } of deadEnds()) {
    const from = nodes[n];
    const reach = LONGEST_NAME / 2;
    let hit: { edge: Edge; i: number; at: Point; far: number } | null = null;
    for (const edge of graph.edges)
      for (let i = 1; i < edge.pts.length; i++) {
        const [p, q] = [edge.pts[i - 1], edge.pts[i]];
        const [ex, ez] = [q[0] - p[0], q[1] - p[1]];
        const across = heading[0] * ez - heading[1] * ex;
        if (Math.abs(across) <= 0.3 * Math.hypot(ex, ez)) continue;
        const far = ((p[0] - from[0]) * ez - (p[1] - from[1]) * ex) / across;
        const t = ((p[0] - from[0]) * heading[1] - (p[1] - from[1]) * heading[0]) / across;
        if (far < 1 || far > (hit?.far ?? reach) || t < 0 || t > 1) continue;
        hit = { edge, i, at: [p[0] + ex * t, p[1] + ez * t], far };
      }
    if (!hit || (hit.far > BREAK && covered(from, hit.at) < 0.5)) continue;
    const { edge, i, at } = hit;
    const node = nodes.push(at) - 1;
    graph.edges.push(
      { a: node, b: edge.b, pts: [at, ...edge.pts.slice(i)] },
      { a: n, b: node, pts: [from, at] },
    );
    edge.b = node;
    edge.pts = [...edge.pts.slice(0, i), at];
  }
}

/** Thinning stops streets short of the picture's edge. */
function reachBorder(graph: Graph) {
  const { nodes, side } = graph;
  armsOf(graph).forEach((arms, n) => {
    if (arms.length !== 1 || arms[0].a === arms[0].b) return;
    const [x, z] = nodes[n];
    const [dx, dz] = headingOf(graph, n, arms[0]);
    const outX = Math.abs(dx) < 0.2 ? Infinity : (dx > 0 ? side - x : -x) / dx;
    const outZ = Math.abs(dz) < 0.2 ? Infinity : (dz > 0 ? side - z : -z) / dz;
    const far = Math.min(outX, outZ);
    if (far > graph.widthAt(nodes[n]) + 6) return;
    nodes[n] = [x + dx * far, z + dz * far];
    const { pts } = arms[0];
    if (arms[0].a === n) pts.unshift(nodes[n]);
    else pts.push(nodes[n]);
  });
}

/**
 * A skeleton bends where streets meet. Every junction moves to the point its
 * arms aim at, wide streets first, and the arms run straight into it.
 */
function settleNodes(graph: Graph) {
  const { nodes, widthAt } = graph;
  armsOf(graph).forEach((arms, n) => {
    if (arms.length < 3) return;
    const node = nodes[n];
    const reach = Math.max(6, widthAt(node));
    // Least squares: the point closest to the lines through all arms.
    let [xx, xz, zz, bx, bz, total] = [0, 0, 0, 0, 0, 0];
    for (const edge of arms) {
      const pts = edge.a === n ? edge.pts : edge.pts.slice().reverse();
      const near = pts.find((p) => apart(p, node) > reach * 0.8);
      const far = pts.find((p) => apart(p, node) > reach * 2.5) ?? pts[pts.length - 1];
      if (!near || apart(near, far) < 3) continue;
      const length = apart(near, far);
      const [ux, uz] = [(far[0] - near[0]) / length, (far[1] - near[1]) / length];
      const weight = widthAt(far) ** 2 + 1;
      total += weight;
      const [px, pxz, pz] = [1 - ux * ux, -ux * uz, 1 - uz * uz].map((v) => v * weight);
      xx += px;
      xz += pxz;
      zz += pz;
      bx += px * near[0] + pxz * near[1];
      bz += pxz * near[0] + pz * near[1];
    }
    const determinant = xx * zz - xz * xz;
    if (determinant < total * total * 0.01) return;
    const at: Point = [(bx * zz - bz * xz) / determinant, (bz * xx - bx * xz) / determinant];
    if (apart(at, node) < reach) nodes[n] = at;
  });
  for (const edge of graph.edges) {
    const [a, b] = [nodes[edge.a], nodes[edge.b]];
    const [clearA, clearB] = [a, b].map((node) => Math.max(4, widthAt(node) * 0.9));
    edge.pts = [
      a,
      ...edge.pts.slice(1, -1).filter((p) => apart(p, a) > clearA && apart(p, b) > clearB),
      b,
    ];
  }
}

/** Leaves out networks too short to be streets. */
function withoutScraps(graph: Graph): Edge[] {
  const group = graph.nodes.map((_, n) => n);
  const root = (n: number): number => (group[n] === n ? n : (group[n] = root(group[n])));
  for (const { a, b } of graph.edges) group[root(a)] = root(b);
  const total = new Map<number, number>();
  for (const { a, pts } of graph.edges)
    total.set(root(a), (total.get(root(a)) ?? 0) + lengthOf(pts));
  return graph.edges.filter(({ a }) => total.get(root(a))! > graph.side * 0.06);
}

/** Averages the steps of a pixel line away. Its ends stay. */
function evenOut(pts: Point[], most: number): Point[] {
  return pts.map((p, i) => {
    const reach = Math.min(Math.round(most), i, pts.length - 1 - i);
    if (!reach) return p;
    let [x, z] = [0, 0];
    for (let k = i - reach; k <= i + reach; k++) {
      x += pts[k][0];
      z += pts[k][1];
    }
    return [x / (reach * 2 + 1), z / (reach * 2 + 1)];
  });
}

/** Douglas-Peucker: leaves out points closer than `tolerance` to the line without them. */
export function simplify(pts: Point[], tolerance: number): Point[] {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  const length = apart(a, b);
  let worst = tolerance;
  let at = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    // A closed line has no direction, only distance from its start.
    const off =
      length < 1e-6
        ? apart(a, p)
        : Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / length;
    if (off <= worst) continue;
    worst = off;
    at = i;
  }
  if (at < 0) return [a, b];
  return simplify(pts.slice(0, at + 1), tolerance).concat(
    simplify(pts.slice(at), tolerance).slice(1),
  );
}
