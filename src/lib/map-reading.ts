import { BASE_ROAD_WIDTH, MAP_ANALYSIS_RES, WORLD_SIZE } from '@/config/constants';
import type { Footprint, RoadPath } from '@/types/world';
import { BUILDING, ROAD, WATER } from './classify';
import { readDrawnMap, type DrawnMap } from './map-inks';
import { readPhoto } from './map-photo';
import { simplify, traceStreets, type Street } from './map-streets';
import { crossesItself, ringArea, type Point } from './polygon';
import { mulberry32 } from './rng';
import { clamp } from './utils';
import { lengthOf } from './worldgen/near';

/** Side of the square picture a map is read from, in pixels. */
export const PICTURE = 768;
/** Pixels along one cell of the finished grid. */
const CELL = PICTURE / MAP_ANALYSIS_RES;
/** Maps of a whole district draw streets thinner than two cars are wide. */
const [NARROWEST, WIDEST] = [5.4, 18];

/** Everything a picture of a map says, in the grid coordinates of a MapAnalysis. */
export interface MapReading {
  cells: number[];
  roadPaths: RoadPath[];
  /** Left out when no building can be told apart from its neighbors, empty in a photo of open country. */
  footprints?: Footprint[];
  /** Trees of the woods. */
  treePoints: Point[];
}

/** Reads the RGBA pixels of a square picture, PICTURE pixels wide: a drawn map or an aerial photograph. */
export function readMap(data: Uint8ClampedArray): MapReading {
  const map = readDrawnMap(data, PICTURE);
  const photo = map ? null : readPhoto(data, PICTURE);
  const { classes, woods } = (map ?? photo)!;
  const streets = map
    ? traceStreets(
        Uint8Array.from(classes, (c) => (c === ROAD ? 1 : 0)),
        map.blank,
        PICTURE,
      )
    : photo!.streets;
  openBridges(classes, streets);
  const footprints = map ? outlinesOf(map) : photo!.lots.map((ring) => ({ ring: toGrid(ring) }));
  // A photo without roofs shows open country. A drawing may just leave its buildings out.
  const wild = photo && !classes.includes(BUILDING);
  return {
    cells: toCells(classes),
    roadPaths: streets.map(({ pts, width }) => {
      const m = clamp((width * WORLD_SIZE) / PICTURE, NARROWEST, WIDEST);
      return { w: m / BASE_ROAD_WIDTH, m, pts: pts.map(([x, z]): Point => [x / CELL, z / CELL]) };
    }),
    ...(footprints.length || wild ? { footprints } : {}),
    treePoints: plantWoods(woods),
  };
}

const toGrid = (pts: Point[]) => pts.flatMap(([x, z]) => [x / CELL, z / CELL]);

/** Water runs on under a street with water on both sides, which makes that street a bridge. */
function openBridges(classes: Uint8Array, streets: Street[]) {
  const wet = (x: number, z: number) => {
    const [px, pz] = [Math.floor(x), Math.floor(z)];
    return (
      px >= 0 && pz >= 0 && px < PICTURE && pz < PICTURE && classes[pz * PICTURE + px] === WATER
    );
  };
  const under: number[] = [];
  for (const { pts, width } of streets)
    for (let i = 1; i < pts.length; i++) {
      const [[ax, az], [bx, bz]] = [pts[i - 1], pts[i]];
      const length = Math.hypot(bx - ax, bz - az);
      if (!length) continue;
      const [dx, dz] = [(bx - ax) / length, (bz - az) / length];
      const reach = width / 2 + 2;
      for (let s = 0; s <= length; s++) {
        const [x, z] = [ax + dx * s, az + dz * s];
        const beside = (side: number) =>
          [3, 8].some((by) =>
            wet(x - dz * (width / 2 + by) * side, z + dx * (width / 2 + by) * side),
          );
        if (!beside(1) || !beside(-1)) continue;
        for (let v = Math.max(0, Math.floor(z - reach)); v <= Math.min(PICTURE - 1, z + reach); v++)
          for (
            let u = Math.max(0, Math.floor(x - reach));
            u <= Math.min(PICTURE - 1, x + reach);
            u++
          )
            if (Math.hypot(u + 0.5 - x, v + 0.5 - z) <= reach) under.push(v * PICTURE + u);
      }
    }
  for (const i of under) classes[i] = WATER;
}

/** Trees in woodland stand about this many pixels apart. */
const TREE_ROOM = 10;

function plantWoods(woods: Uint8Array): Point[] {
  const rng = mulberry32(0x5bd1e995);
  const trees: Point[] = [];
  for (let z = 0; z < PICTURE; z += TREE_ROOM)
    for (let x = 0; x < PICTURE; x += TREE_ROOM) {
      const [px, pz] = [x + rng() * TREE_ROOM, z + rng() * TREE_ROOM];
      const i =
        Math.min(PICTURE - 1, Math.floor(pz)) * PICTURE + Math.min(PICTURE - 1, Math.floor(px));
      if (woods[i]) trees.push([px / CELL, pz / CELL]);
    }
  return trees;
}

/** What covers most of each cell. */
function toCells(classes: Uint8Array): number[] {
  const cells = new Array<number>(MAP_ANALYSIS_RES * MAP_ANALYSIS_RES);
  for (let i = 0; i < cells.length; i++) {
    const start = (Math.floor(i / MAP_ANALYSIS_RES) * PICTURE + (i % MAP_ANALYSIS_RES)) * CELL;
    const counts = [0, 0, 0, 0, 0];
    for (let z = 0; z < CELL; z++)
      for (let x = 0; x < CELL; x++) counts[classes[start + z * PICTURE + x]]++;
    cells[i] = counts.indexOf(Math.max(...counts));
  }
  return cells;
}

/** Smallest patch taken for a building, in pixels. */
const SMALLEST_PLOT = 36;

/** Walls of every building, with the courtyards they enclose. */
function outlinesOf({ plots }: DrawnMap): Footprint[] {
  // Corners of the pixel grid. Every pixel edge on an outline runs clockwise around its plot.
  const wide = PICTURE + 1;
  const edges = new Map<number, Map<number, number[]>>();
  const areas = new Map<number, number>();
  const add = (plot: number, from: number, to: number) => {
    let mine = edges.get(plot);
    if (!mine) edges.set(plot, (mine = new Map()));
    const ways = mine.get(from);
    if (ways) ways.push(to);
    else mine.set(from, [to]);
  };
  for (let i = 0; i < plots.length; i++) {
    const plot = plots[i];
    if (!plot) continue;
    areas.set(plot, (areas.get(plot) ?? 0) + 1);
    const x = i % PICTURE;
    const z = (i / PICTURE) | 0;
    const corner = z * wide + x;
    if (z === 0 || plots[i - PICTURE] !== plot) add(plot, corner, corner + 1);
    if (x === PICTURE - 1 || plots[i + 1] !== plot) add(plot, corner + 1, corner + 1 + wide);
    if (z === PICTURE - 1 || plots[i + PICTURE] !== plot)
      add(plot, corner + 1 + wide, corner + wide);
    if (x === 0 || plots[i - 1] !== plot) add(plot, corner + wide, corner);
  }

  const footprints: Footprint[] = [];
  edges.forEach((ways, plot) => {
    if (areas.get(plot)! < SMALLEST_PLOT) return;
    const rings: Point[][] = [];
    for (let start = first(ways); start !== undefined; start = first(ways)) {
      const loop: Point[] = [];
      let at = start;
      let heading = 0;
      do {
        loop.push([at % wide, Math.floor(at / wide)]);
        const next = ways.get(at)!;
        // Where two corners of a plot touch, turning right stays on the same side of the gap.
        const right = heading === 1 ? wide : heading === wide ? -1 : heading === -1 ? -wide : 1;
        const k = Math.max(0, next.indexOf(at + right));
        const to = next.splice(k, 1)[0];
        if (!next.length) ways.delete(at);
        heading = to - at;
        at = to;
      } while (at !== start);
      rings.push(squareUp(simplifyRing(loop)));
    }
    rings.sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)));
    const [ring, ...holes] = rings.filter((r) => r.length > 2 && Math.abs(ringArea(r)) > 20);
    if (!ring) return;
    footprints.push({
      ring: toGrid(ring),
      ...(holes.length ? { holes: holes.map(toGrid) } : {}),
    });
  });
  return footprints;
}

const first = (ways: Map<number, number[]>): number | undefined => ways.keys().next().value;

/** A closed line without the steps of its pixels: it is split at the two corners farthest apart. */
function simplifyRing(loop: Point[]): Point[] {
  const farthest = ([x, z]: Point) =>
    loop.reduce(
      (best, p, i) => {
        const far = Math.hypot(p[0] - x, p[1] - z);
        return far > best.far ? { i, far } : best;
      },
      { i: 0, far: -1 },
    ).i;
  const a = farthest(loop[0]);
  const turned = loop.slice(a).concat(loop.slice(0, a));
  const b = (farthest(loop[a]) - a + loop.length) % loop.length;
  const there = simplify(turned.slice(0, b + 1), 1.3);
  const back = simplify(turned.slice(b).concat([turned[0]]), 1.3);
  return there.slice(0, -1).concat(back.slice(0, -1));
}

interface Wall {
  /** A point on the wall and its direction, in a frame turned to fit the building. */
  p: Point;
  d: Point;
  /** 0 along the first axis, 1 along the second, 2 at a slant. */
  runs: 0 | 1 | 2;
  length: number;
}

/** Steps in a wall smaller than this come from the pixels, not the building. */
const STEP = 3;

/** Turned by this angle, a building's walls run along the axes: the way around, measured along them, is shortest. */
function wallAngle(ring: Point[]): number {
  const around = (angle: number) => {
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    return ring.reduce((sum, [x, z], i) => {
      const [nx, nz] = ring[(i + 1) % ring.length];
      const [dx, dz] = [nx - x, nz - z];
      return sum + Math.abs(dx * c + dz * s) + Math.abs(dz * c - dx * s);
    }, 0);
  };
  let best = 0;
  let least = Infinity;
  const search = (from: number, to: number, step: number) => {
    for (let angle = from; angle < to; angle += step) {
      const length = around(angle);
      if (length < least) [best, least] = [angle, length];
    }
  };
  search(0, Math.PI / 2, Math.PI / 60);
  search(best - Math.PI / 60, best + Math.PI / 60, Math.PI / 360);
  return best;
}

/** A building that fills this much of the box around it is a plain rectangle. */
const PLAIN = 0.8;
/** Area over the square of the way around it, 1 for a circle: an octagon has 0.95, a square 0.79. */
const ROUND = 0.94;

/** Makes walls meet at right angles where they nearly do. Round and irregular buildings stay as they are. */
export function squareUp(ring: Point[]): Point[] {
  const area = ringArea(ring);
  if (4 * Math.PI * Math.abs(area) > ROUND * lengthOf([...ring, ring[0]]) ** 2) return ring;
  const angle = wallAngle(ring);
  const [ux, uz] = [Math.cos(angle), Math.sin(angle)];
  const turned = ring.map(([x, z]): Point => [x * ux + z * uz, z * ux - x * uz]);
  const back = ([x, z]: Point): Point => [x * ux - z * uz, x * uz + z * ux];

  const [us, vs] = [turned.map((p) => p[0]), turned.map((p) => p[1])];
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const [long, deep] = [u1 - u0, v1 - v0];
  if (Math.abs(area) > long * deep * PLAIN) {
    // Every side moves in by the same bit, so that the rectangle covers as much as the building.
    const by = (long + deep - Math.sqrt((long - deep) ** 2 + 4 * Math.abs(area))) / 4;
    const box: Point[] = [
      [u0 + by, v0 + by],
      [u1 - by, v0 + by],
      [u1 - by, v1 - by],
      [u0 + by, v1 - by],
    ];
    return (area > 0 ? box : box.reverse()).map(back);
  }

  let walls = turned.map(([ax, az], i): Wall => {
    const [bx, bz] = turned[(i + 1) % turned.length];
    const [dx, dz] = [bx - ax, bz - az];
    const runs =
      Math.abs(dz) < Math.abs(dx) * 0.45 ? 0 : Math.abs(dx) < Math.abs(dz) * 0.45 ? 1 : 2;
    return {
      p: [(ax + bx) / 2, (az + bz) / 2],
      d: runs === 0 ? [Math.sign(dx), 0] : runs === 1 ? [0, Math.sign(dz)] : [dx, dz],
      runs,
      length: Math.hypot(dx, dz),
    };
  });
  // So do slanted corners, unless they are a good part of the building.
  const corner = Math.max(7, 0.4 * Math.sqrt(Math.abs(area)));
  walls = walls.filter((wall) => wall.length > (wall.runs === 2 ? corner : STEP));
  // Walls in line become one; parallel ones farther apart get a wall between them.
  for (let i = 0; i < walls.length && walls.length > 2;) {
    const [one, two] = [walls[i], walls[(i + 1) % walls.length]];
    if (one.runs === 2 || one.runs !== two.runs) {
      i++;
      continue;
    }
    const across = one.runs === 0 ? 1 : 0;
    const share = two.length / (one.length + two.length);
    const between: Point = [
      one.p[0] + (two.p[0] - one.p[0]) * share,
      one.p[1] + (two.p[1] - one.p[1]) * share,
    ];
    const step = two.p[across] - one.p[across];
    if (Math.abs(step) < STEP) {
      walls[i] = { ...one, p: between, length: one.length + two.length };
      walls.splice((i + 1) % walls.length, 1);
      i = 0;
    } else {
      const half = one.length / 2;
      const p: Point = [one.p[0] + one.d[0] * half, one.p[1] + one.d[1] * half];
      const d: Point = across ? [0, Math.sign(step)] : [Math.sign(step), 0];
      walls.splice(i + 1, 0, { p, d, runs: across, length: Math.abs(step) });
      i += 2;
    }
  }
  if (walls.length < 4) return ring;
  const corners = walls.map((wall, i): Point | null => {
    const { p, d } = walls[(i + walls.length - 1) % walls.length];
    const across = d[0] * wall.d[1] - d[1] * wall.d[0];
    if (Math.abs(across) < 1e-6) return null;
    const t = ((wall.p[0] - p[0]) * wall.d[1] - (wall.p[1] - p[1]) * wall.d[0]) / across;
    const [x, z] = [p[0] + d[0] * t, p[1] + d[1] * t];
    return [x * ux - z * uz, x * uz + z * ux];
  });
  const squared = corners.filter((p): p is Point => !!p);
  const kept = Math.abs(ringArea(squared) / ringArea(ring));
  return squared.length === walls.length && kept > 0.8 && kept < 1.25 && !crossesItself(squared)
    ? squared
    : ring;
}
