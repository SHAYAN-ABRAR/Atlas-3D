/**
 * OpenStreetMap features for one square of ground: downloads them from the
 * Overpass API and turns them into the grid, streets, footprints and trees
 * that world generation reads. Grid coordinates run 0..res with north at the top.
 */

import { metersPerDegree, type Bbox } from '@/lib/geo';
import { clamp } from '@/lib/utils';
import type { Footprint, RoadPath } from '@/types/world';

/** Public Overpass instances, tried in order: any one can be overloaded. */
const OVERPASS_ENDPOINTS = process.env.NEXT_PUBLIC_OVERPASS_URL
  ? [process.env.NEXT_PUBLIC_OVERPASS_URL]
  : [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter',
      'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
      'https://overpass.private.coffee/api/interpreter',
    ];
/** A hung mirror must not eat the whole budget. */
const MIRROR_TIMEOUT_MS = 25000;
const MAX_BUILDINGS = 6000;
const MAX_TREES = 4000;

export const TERRAIN = 0;
export const WATER = 1;
export const VEGETATION = 2;
export const ROAD = 3;
export const BUILDING = 4;

type Tags = Record<string, string>;
type GeoPath = { lat: number; lon: number }[];

export interface OsmElement {
  type: string;
  tags?: Tags;
  lat?: number;
  lon?: number;
  geometry?: GeoPath;
  members?: { role: string; geometry?: GeoPath }[];
}

/* ------------------------------------------------------------------ */
/* Download                                                            */
/* ------------------------------------------------------------------ */

export function buildOverpassQuery(bbox: Bbox): string {
  const bb = bbox.map((v) => v.toFixed(6)).join(',');
  // Streets, water and green space come first and complete; buildings and
  // trees follow with a cap, so a dense city can never crowd out its roads.
  return `[out:json][timeout:40];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|pedestrian|footway|path|cycleway|track|busway)(_link)?$"](${bb});
  way["natural"~"^(water|wood|scrub|coastline)$"](${bb});
  way["water"](${bb});
  way["waterway"~"^(river|riverbank|canal|stream|dock)$"](${bb});
  way["landuse"~"^(forest|grass|meadow|recreation_ground|village_green|cemetery|reservoir|basin|orchard)$"](${bb});
  way["leisure"~"^(park|garden|pitch|golf_course|nature_reserve)$"](${bb});
  relation["natural"~"^(water|wood)$"](${bb});
  relation["waterway"="riverbank"](${bb});
  relation["landuse"~"^(forest|grass|meadow|reservoir|basin)$"](${bb});
  relation["leisure"~"^(park|garden)$"](${bb});
);
out geom;
(
  way["building"](${bb});
  way["building:part"](${bb});
  relation["building"](${bb});
);
out geom qt ${MAX_BUILDINGS};
node["natural"="tree"](${bb});
out qt ${MAX_TREES};`;
}

const downloads = new Map<string, Promise<OsmElement[]>>();

/** Repeat requests for the same square reuse the first answer. */
export function fetchOsm(bbox: Bbox, signal?: AbortSignal): Promise<OsmElement[]> {
  const key = bbox.map((v) => v.toFixed(5)).join(',');
  const cached = downloads.get(key);
  if (cached) return cached;
  const download = fetchFromMirrors(buildOverpassQuery(bbox), signal);
  downloads.set(key, download);
  download.catch(() => downloads.delete(key));
  if (downloads.size > 6) downloads.delete(downloads.keys().next().value as string);
  return download;
}

async function fetchFromMirrors(query: string, signal?: AbortSignal): Promise<OsmElement[]> {
  let lastError: unknown = new Error('no Overpass endpoint reachable');
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const attempt = new AbortController();
    const cancel = () => attempt.abort();
    const timer = setTimeout(cancel, MIRROR_TIMEOUT_MS);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: attempt.signal,
      });
      if (!res.ok) throw new Error(`Overpass ${res.status}`);
      const json = (await res.json()) as { elements?: OsmElement[]; remark?: string };
      // Overload arrives as a normal answer with a remark and half the data.
      if (!json.elements || /error/i.test(json.remark ?? ''))
        throw new Error(json.remark ?? 'Overpass sent no data');
      return json.elements;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
  throw lastError;
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

export type Ring = [number, number][]; // grid-space [x, z]

export function toGrid(geometry: GeoPath, bbox: Bbox, res: number): Ring {
  const [south, west, north, east] = bbox;
  return geometry
    .filter(Boolean) // clipped members arrive with null points
    .map(({ lat, lon }) => [
      ((lon - west) / (east - west)) * res,
      ((north - lat) / (north - south)) * res, // north at the top of the grid
    ]);
}

const same = (a: [number, number], b: [number, number]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
const isClosed = (ring: Ring) => ring.length > 3 && same(ring[0], ring[ring.length - 1]);

/**
 * Joins the member ways of a multipolygon into closed rings. Rivers and big
 * lakes are always split into many ways that only close once joined.
 */
export function assembleRings(parts: Ring[]): Ring[] {
  const rings: Ring[] = [];
  const open = parts.filter((p) => p.length > 1).map((p) => p.slice());
  while (open.length) {
    const ring = open.pop()!;
    let joined = true;
    while (!isClosed(ring) && joined) {
      joined = false;
      const tail = ring[ring.length - 1];
      for (let i = 0; i < open.length; i++) {
        const next = open[i];
        if (same(next[0], tail)) ring.push(...next.slice(1));
        else if (same(next[next.length - 1], tail)) ring.push(...next.slice(0, -1).reverse());
        else continue;
        open.splice(i, 1);
        joined = true;
        break;
      }
    }
    if (isClosed(ring)) rings.push(ring);
  }
  return rings;
}

/** Every closed outline of an element: outer boundaries first, then holes. */
function outlines(el: OsmElement, bbox: Bbox, res: number): { outer: Ring[]; inner: Ring[] } {
  if (el.geometry) {
    const ring = toGrid(el.geometry, bbox, res);
    return { outer: isClosed(ring) ? [ring] : [], inner: [] };
  }
  const side = (inner: boolean) =>
    assembleRings(
      (el.members ?? [])
        .filter((m) => m.geometry && (m.role === 'inner') === inner)
        .map((m) => toGrid(m.geometry!, bbox, res)),
    );
  return { outer: side(false), inner: side(true) };
}

/** Even-odd scanline fill, so inner rings stay as they were. */
function fillRings(cells: number[], res: number, rings: Ring[], cls: number): void {
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const ring of rings)
    for (const [, z] of ring) {
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
    }
  for (let z = Math.max(0, Math.floor(z0)); z <= Math.min(res - 1, Math.ceil(z1)); z++) {
    const scan = z + 0.5;
    const xs: number[] = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const [ax, az] = ring[i];
        const [bx, bz] = ring[(i + 1) % ring.length];
        if (az <= scan === bz <= scan) continue;
        xs.push(ax + ((scan - az) / (bz - az)) * (bx - ax));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.round(xs[k]));
      const to = Math.min(res - 1, Math.round(xs[k + 1]) - 1);
      for (let x = from; x <= to; x++) cells[z * res + x] = cls;
    }
  }
}

/** Paints a polyline with the given radius (0 = single cell). */
function strokeLine(cells: number[], res: number, line: Ring, cls: number, radius: number): void {
  const paint = (x: number, z: number) => {
    for (let dz = -radius; dz <= radius; dz++)
      for (let dx = -radius; dx <= radius; dx++) {
        const cx = Math.floor(x) + dx;
        const cz = Math.floor(z) + dz;
        if (cx >= 0 && cz >= 0 && cx < res && cz < res) cells[cz * res + cx] = cls;
      }
  };
  for (const piece of clipPath(line, res)) {
    for (let i = 1; i < piece.length; i++) {
      const [ax, az] = piece[i - 1];
      const [bx, bz] = piece[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) * 2));
      for (let s = 0; s <= steps; s++)
        paint(ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps);
    }
  }
}

/**
 * Clips a polyline to the grid square [0, res], splitting it into the
 * sub-paths that lie inside (Liang–Barsky per segment). Clamping instead
 * would drag exit points along the border and bend the road.
 */
export function clipPath(pts: Ring, res: number): Ring[] {
  const out: Ring[] = [];
  let current: Ring = [];
  const flush = () => {
    if (current.length >= 2) out.push(current);
    current = [];
  };
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1];
    const [bx, bz] = pts[i];
    const dx = bx - ax;
    const dz = bz - az;
    let t0 = 0;
    let t1 = 1;
    let rejected = false;
    for (const [p, q] of [
      [-dx, ax],
      [dx, res - ax],
      [-dz, az],
      [dz, res - az],
    ]) {
      if (p === 0) {
        if (q < 0) rejected = true;
        continue;
      }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
    if (rejected || t0 > t1) {
      flush();
      continue;
    }
    // Untouched vertices keep their exact value: shared ones mark junctions.
    const enter: [number, number] = t0 === 0 ? [ax, az] : [ax + dx * t0, az + dz * t0];
    const exit: [number, number] = t1 === 1 ? [bx, bz] : [ax + dx * t1, az + dz * t1];
    if (current.length === 0 || t0 > 0) {
      flush();
      current = [enter];
    }
    current.push(exit);
    if (t1 < 1) flush();
  }
  flush();
  return out;
}

/**
 * The sea has no outline of its own: a coastline has land on its left and
 * water on its right. Flooding from both sides decides every cell.
 */
function fillSea(cells: number[], res: number, coast: Ring[]): void {
  const shore = new Array<number>(res * res).fill(0);
  const pieces = coast.flatMap((line) => clipPath(line, res));
  if (pieces.length === 0) return;
  for (const piece of pieces) strokeLine(shore, res, piece, 1, 0);
  const side = new Int8Array(res * res); // 1 sea, -1 land
  const queue: number[] = [];
  const seed = (x: number, z: number, value: number) => {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (cx < 0 || cz < 0 || cx >= res || cz >= res) return;
    const i = cz * res + cx;
    if (shore[i] || side[i]) return;
    side[i] = value;
    queue.push(i);
  };
  for (const piece of pieces) {
    for (let i = 1; i < piece.length; i++) {
      const [ax, az] = piece[i - 1];
      const [bx, bz] = piece[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-6) continue;
      const rx = (-(bz - az) / len) * 1.6;
      const rz = ((bx - ax) / len) * 1.6;
      for (let s = 0.5; s < len; s += 1) {
        const x = ax + ((bx - ax) * s) / len;
        const z = az + ((bz - az) * s) / len;
        seed(x + rx, z + rz, 1);
        seed(x - rx, z - rz, -1);
      }
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const x = i % res;
    const z = (i - x) / res;
    for (const [nx, nz] of [
      [x + 1, z],
      [x - 1, z],
      [x, z + 1],
      [x, z - 1],
    ]) {
      if (nx < 0 || nz < 0 || nx >= res || nz >= res) continue;
      const n = nz * res + nx;
      if (shore[n] || side[n]) continue;
      side[n] = side[i];
      queue.push(n);
    }
  }
  for (let i = 0; i < side.length; i++) if (side[i] === 1) cells[i] = WATER;
}

/* ------------------------------------------------------------------ */
/* Streets                                                             */
/* ------------------------------------------------------------------ */

/** Carriageway width in metres per road class, where the map records none. */
const ROAD_METERS: Record<string, number> = {
  motorway: 11,
  trunk: 10.5,
  primary: 10,
  secondary: 9,
  tertiary: 7.5,
  residential: 6.4,
  unclassified: 6.4,
  busway: 7,
  living_street: 5,
  service: 4,
  track: 3,
  pedestrian: 4.5,
  footway: 2,
  path: 1.8,
  cycleway: 2.2,
};
const FOOT_ONLY = /^(pedestrian|footway|path|cycleway)$/;

/** Width multiplier per OSM road class. */
function roadWidthClass(highway: string): number {
  if (/^(motorway|trunk)$/.test(highway)) return 1.7;
  if (highway === 'primary') return 1.5;
  if (/^(secondary|tertiary)$/.test(highway)) return 1.2;
  return 1;
}

/** "12", "12 m", "40 ft" or "40'" in metres. */
function meters(value?: string): number | undefined {
  const m = value?.trim().match(/^(\d+(?:\.\d+)?)\s*(m|ft|')?/i);
  if (!m) return undefined;
  return parseFloat(m[1]) * (/ft|'/i.test(m[2] ?? '') ? 0.3048 : 1);
}

function isDrawnStreet(tags: Tags): boolean {
  if (!tags.highway || tags.area === 'yes' || tags.indoor === 'yes') return false;
  if (tags.tunnel && !/^(no|building_passage)$/.test(tags.tunnel)) return false;
  // Sidewalks and crossings are built with the street they belong to.
  if (/^(sidewalk|crossing|traffic_island|access_aisle|link)$/.test(tags.footway ?? ''))
    return false;
  return !/^(driveway|parking_aisle|drive-through)$/.test(tags.service ?? '');
}

/**
 * Exact road centerlines in grid coordinates, clipped to the grid square.
 * These ride along with the rasterized cells so world generation can lay
 * streets with their true curves instead of re-tracing pixels.
 */
export function extractRoadPaths(elements: OsmElement[], bbox: Bbox, res: number): RoadPath[] {
  const paths: RoadPath[] = [];
  for (const el of elements) {
    const tags = el.tags;
    if (!tags || !el.geometry || !isDrawnStreet(tags)) continue;
    const highway = tags.highway.replace(/_link$/, '');
    const laneCount = Math.round(parseFloat(tags.lanes ?? ''));
    const lanes = laneCount >= 1 && laneCount <= 12 ? laneCount : undefined;
    const foot = FOOT_ONLY.test(highway);
    const width =
      meters(tags.width) ?? (lanes && !foot ? lanes * 3.2 + 0.5 : (ROAD_METERS[highway] ?? 5));
    const oneway =
      /^(yes|1|true|-1)$/.test(tags.oneway ?? '') ||
      tags.junction === 'roundabout' ||
      highway === 'motorway';
    const raised = !!tags.bridge && tags.bridge !== 'no';
    const common: Omit<RoadPath, 'pts'> = {
      w: roadWidthClass(highway),
      m: Math.round(clamp(width, foot ? 1.5 : 2.6, 32) * 10) / 10,
      ...(lanes ? { lanes } : {}),
      ...(oneway ? { oneway } : {}),
      ...(raised ? { deck: 5.5 * clamp(parseInt(tags.layer ?? '1', 10) || 1, 1, 3) } : {}),
      ...(foot ? { foot } : {}),
    };
    let line = toGrid(el.geometry, bbox, res);
    if (tags.oneway === '-1') line = line.reverse();
    for (const pts of clipPath(line, res)) paths.push({ ...common, pts });
  }
  return paths;
}

/* ------------------------------------------------------------------ */
/* Buildings                                                           */
/* ------------------------------------------------------------------ */

const LEVEL_METERS = 3.1;
const round = (v: number) => Math.round(v * 1000) / 1000;

const ringArea = (ring: Ring) => {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    sum += ax * bz - bx * az;
  }
  return sum / 2;
};

const inside = (x: number, z: number, ring: Ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[j];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) hit = !hit;
  }
  return hit;
};

const centroid = (ring: Ring): [number, number] => [
  ring.reduce((s, p) => s + p[0], 0) / ring.length,
  ring.reduce((s, p) => s + p[1], 0) / ring.length,
];

/** Drops the closing point and points that sit on a straight wall. */
function cleanRing(ring: Ring, tolerance: number): Ring {
  const open = isClosed(ring) ? ring.slice(0, -1) : ring;
  const out = open.filter((p, i) => {
    const q = open[(i + open.length - 1) % open.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > tolerance;
  });
  return out.filter((p, i) => {
    const a = out[(i + out.length - 1) % out.length];
    const b = out[(i + 1) % out.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const off = Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / len;
    return off > tolerance || out.length <= 4;
  });
}

export function extractFootprints(elements: OsmElement[], bbox: Bbox, res: number): Footprint[] {
  const cellMeters = ((bbox[2] - bbox[0]) * metersPerDegree((bbox[0] + bbox[2]) / 2).lat) / res;
  const tolerance = 0.12 / cellMeters;
  interface Shape {
    ring: Ring;
    footprint: Footprint;
    area: number;
    part: boolean;
  }
  const shapes: Shape[] = [];
  for (const el of elements) {
    const tags = el.tags ?? {};
    const part = !!tags['building:part'] && tags['building:part'] !== 'no';
    if (!part && (!tags.building || /^(no|roof|carport)$/.test(tags.building))) continue;
    const { outer, inner } = outlines(el, bbox, res);
    const levels = parseFloat(tags['building:levels'] ?? '');
    const minLevel = parseFloat(tags['building:min_level'] ?? '');
    const h = meters(tags.height) ?? (levels > 0 ? levels * LEVEL_METERS : undefined);
    const base = meters(tags.min_height) ?? (minLevel > 0 ? minLevel * LEVEL_METERS : undefined);
    const pitched = /^(gabled|hipped|half-hipped|pyramidal|gambrel|mansard|saltbox)$/.test(
      tags['roof:shape'] ?? '',
    );
    for (const raw of outer) {
      const ring = cleanRing(raw, tolerance);
      if (ring.length < 3) continue;
      const [cx, cz] = centroid(ring);
      if (cx < 0 || cz < 0 || cx > res || cz > res) continue;
      const area = Math.abs(ringArea(ring));
      if (area * cellMeters * cellMeters < 6) continue; // sheds and mapping slips
      const holes = inner
        .filter((hole) => inside(hole[0][0], hole[0][1], ring))
        .map((hole) => cleanRing(hole, tolerance))
        .filter((hole) => hole.length >= 3);
      shapes.push({
        ring,
        area,
        part,
        footprint: {
          ring: ring.flat().map(round),
          ...(holes.length ? { holes: holes.map((hole) => hole.flat().map(round)) } : {}),
          ...(h !== undefined ? { h: Math.round(clamp(h, 2.4, 830) * 10) / 10 } : {}),
          ...(base ? { base: Math.round(base * 10) / 10 } : {}),
          ...(tags['roof:shape']
            ? { roof: pitched ? ('pyramid' as const) : ('flat' as const) }
            : {}),
        },
      });
    }
  }

  // Detailed landmarks are mapped as parts. Where parts cover an outline,
  // they replace it; drawing both would bury the detail in a box.
  const parts = shapes.filter((s) => s.part);
  const whole = shapes.filter((s) => {
    if (s.part) return false;
    let covered = 0;
    for (const p of parts) {
      const [x, z] = centroid(p.ring);
      if (!p.footprint.base && inside(x, z, s.ring)) covered += p.area;
    }
    return covered < s.area * 0.5;
  });
  return [...whole, ...parts]
    .sort((a, b) => b.area - a.area)
    .slice(0, MAX_BUILDINGS)
    .map((s) => s.footprint);
}

export function extractTrees(elements: OsmElement[], bbox: Bbox, res: number): [number, number][] {
  const trees: [number, number][] = [];
  for (const el of elements) {
    if (el.type !== 'node' || el.tags?.natural !== 'tree') continue;
    const [[x, z]] = toGrid([{ lat: el.lat!, lon: el.lon! }], bbox, res);
    if (x >= 0 && z >= 0 && x <= res && z <= res) trees.push([round(x), round(z)]);
  }
  return trees;
}

/* ------------------------------------------------------------------ */
/* Grid                                                                */
/* ------------------------------------------------------------------ */

const WATERWAY_METERS: Record<string, number> = { river: 16, canal: 9, stream: 3, dock: 12 };

export function rasterizeOsm(elements: OsmElement[], bbox: Bbox, res: number): number[] {
  const cells = new Array<number>(res * res).fill(TERRAIN);
  const cellMeters = ((bbox[2] - bbox[0]) * metersPerDegree((bbox[0] + bbox[2]) / 2).lat) / res;

  // Ground covers first, then buildings, then roads — so streets always
  // stay continuous and buildings never bury the road network.
  const areas: [(t: Tags) => boolean, number][] = [
    [
      (t) =>
        (!!t.landuse && !/^(reservoir|basin)$/.test(t.landuse)) ||
        !!t.leisure ||
        /^(wood|scrub)$/.test(t.natural ?? ''),
      VEGETATION,
    ],
    [
      (t) =>
        t.natural === 'water' ||
        !!t.water ||
        /^(riverbank|dock)$/.test(t.waterway ?? '') ||
        /^(reservoir|basin)$/.test(t.landuse ?? ''),
      WATER,
    ],
  ];
  const fill = (match: (t: Tags) => boolean, cls: number) => {
    for (const el of elements) {
      if (!match(el.tags ?? {})) continue;
      const { outer, inner } = outlines(el, bbox, res);
      if (outer.length) fillRings(cells, res, [...outer, ...inner], cls);
    }
  };
  for (const [match, cls] of areas) fill(match, cls);
  fillSea(
    cells,
    res,
    elements
      .filter((el) => el.tags?.natural === 'coastline' && el.geometry)
      .map((el) => toGrid(el.geometry!, bbox, res)),
  );
  for (const el of elements) {
    const kind = el.tags?.waterway;
    if (!kind || !el.geometry || !(kind in WATERWAY_METERS) || el.tags?.tunnel) continue;
    const line = toGrid(el.geometry, bbox, res);
    if (isClosed(line)) continue;
    const width = (meters(el.tags?.width) ?? WATERWAY_METERS[kind]) / cellMeters;
    strokeLine(cells, res, line, WATER, Math.floor(width / 2));
  }
  fill((t) => (!!t.building && t.building !== 'no') || !!t['building:part'], BUILDING);
  for (const el of elements) {
    if (!el.tags || !el.geometry || !isDrawnStreet(el.tags) || FOOT_ONLY.test(el.tags.highway))
      continue;
    const major = /^(motorway|trunk|primary)$/.test(el.tags.highway);
    strokeLine(cells, res, toGrid(el.geometry, bbox, res), ROAD, major && cellMeters < 9 ? 1 : 0);
  }
  return cells;
}
