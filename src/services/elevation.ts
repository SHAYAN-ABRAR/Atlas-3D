import { metersPerDegree, metersPerPixel, toTile, type Bbox } from '@/lib/geo';
import { insideRings, type Point } from '@/lib/polygon';
import { clamp } from '@/lib/utils';
import type { ElevationGrid, Footprint } from '@/types/world';

/**
 * Ground elevation for a square of ground. AWS Terrain Tiles first (global,
 * about 30 m detail), then the coarser Open-Meteo elevation API. Resolves to
 * null when both fail: the caller then builds on flat ground.
 */

const TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const OPEN_METEO = 'https://api.open-meteo.com/v1/elevation';
/** Metres between the heights that are kept. */
const POST = 10;
const TILE_PX = 256;
const REQUEST_TIMEOUT_MS = 10000;

/** Metres above sea level stored in one Terrarium pixel. */
export const decodeTerrarium = (r: number, g: number, b: number) => r * 256 + g + b / 256 - 32768;

async function get(url: string, signal?: AbortSignal): Promise<Response> {
  const attempt = new AbortController();
  const cancel = () => attempt.abort();
  const timer = setTimeout(cancel, REQUEST_TIMEOUT_MS);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const res = await fetch(url, { signal: attempt.signal });
    if (!res.ok) throw new Error(`Elevation ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

async function tilePixels(url: string, signal?: AbortSignal): Promise<Uint8ClampedArray> {
  const blob = await (await get(url, signal)).blob();
  // The colors are numbers: any color management would corrupt the heights.
  const bitmap = await createImageBitmap(blob, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TILE_PX;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(bitmap, 0, 0, TILE_PX, TILE_PX);
  bitmap.close();
  return ctx.getImageData(0, 0, TILE_PX, TILE_PX).data;
}

async function fromTiles(bbox: Bbox, signal?: AbortSignal): Promise<ElevationGrid> {
  const [south, west, north, east] = bbox;
  const lat = (south + north) / 2;
  let zoom = 15;
  while (zoom > 10 && metersPerPixel(lat, zoom) < 7) zoom--;
  const nw = toTile({ lat: north, lon: west }, zoom);
  const se = toTile({ lat: south, lon: east }, zoom);
  const x0 = Math.floor(nw.x);
  const y0 = Math.floor(nw.y);
  const across = Math.floor(se.x) - x0 + 1;
  const down = Math.floor(se.y) - y0 + 1;
  const tiles = await Promise.all(
    Array.from({ length: across * down }, (_, i) =>
      tilePixels(
        `${TILES}/${zoom}/${x0 + (i % across)}/${y0 + Math.floor(i / across)}.png`,
        signal,
      ),
    ),
  );
  const pixel = (px: number, py: number) => {
    const x = clamp(px, 0, across * TILE_PX - 1);
    const y = clamp(py, 0, down * TILE_PX - 1);
    const data = tiles[Math.floor(y / TILE_PX) * across + Math.floor(x / TILE_PX)];
    const i = ((y % TILE_PX) * TILE_PX + (x % TILE_PX)) * 4;
    return decodeTerrarium(data[i], data[i + 1], data[i + 2]);
  };
  const values: number[] = [];
  const n = clamp(Math.round(((north - south) * metersPerDegree(lat).lat) / POST) + 1, 33, 161);
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const at = toTile(
        {
          lat: north + ((south - north) * row) / (n - 1),
          lon: west + ((east - west) * col) / (n - 1),
        },
        zoom,
      );
      const px = (at.x - x0) * TILE_PX - 0.5;
      const py = (at.y - y0) * TILE_PX - 0.5;
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      const fx = px - ix;
      const fy = py - iy;
      values.push(
        (pixel(ix, iy) * (1 - fx) + pixel(ix + 1, iy) * fx) * (1 - fy) +
          (pixel(ix, iy + 1) * (1 - fx) + pixel(ix + 1, iy + 1) * fx) * fy,
      );
    }
  }
  return { width: n, height: n, values, source: 'terrain-tiles' };
}

async function fromOpenMeteo(bbox: Bbox, signal?: AbortSignal): Promise<ElevationGrid> {
  const [south, west, north, east] = bbox;
  const n = 10; // one request carries at most 100 points
  const lats: string[] = [];
  const lons: string[] = [];
  for (let row = 0; row < n; row++)
    for (let col = 0; col < n; col++) {
      lats.push((north + ((south - north) * row) / (n - 1)).toFixed(5));
      lons.push((west + ((east - west) * col) / (n - 1)).toFixed(5));
    }
  const res = await get(
    `${OPEN_METEO}?latitude=${lats.join(',')}&longitude=${lons.join(',')}`,
    signal,
  );
  const { elevation } = (await res.json()) as { elevation?: number[] };
  if (elevation?.length !== n * n || !elevation.every(Number.isFinite))
    throw new Error('Elevation answer is incomplete');
  return { width: n, height: n, values: elevation, source: 'open-meteo' };
}

/**
 * Evens out noise from single trees, walls and cars without flattening real
 * slopes. Heights of a different `kind` do not mix.
 */
export function smoothElevation(
  grid: ElevationGrid,
  passes: number,
  kind?: ArrayLike<unknown>,
): ElevationGrid {
  const { width, height } = grid;
  let values = grid.values;
  for (let pass = 0; pass < passes; pass++) {
    const next = new Array<number>(values.length);
    for (let z = 0; z < height; z++)
      for (let x = 0; x < width; x++) {
        let sum = 0;
        let weight = 0;
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const nz = z + dz;
            if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;
            if (kind && kind[nz * width + nx] !== kind[z * width + x]) continue;
            const w = (2 - Math.abs(dx)) * (2 - Math.abs(dz));
            sum += values[nz * width + nx] * w;
            weight += w;
          }
        next[z * width + x] = sum / weight;
      }
    values = next;
  }
  return { ...grid, values: values.map((v) => Math.round(v * 10) / 10) };
}

/** Reads a square map at every post of a grid. */
function atPosts<T>({ width, height }: ElevationGrid, map: T[]): T[] {
  const cells = Math.sqrt(map.length);
  const at = (post: number, posts: number) =>
    Math.min(cells - 1, Math.floor((post / (posts - 1)) * cells));
  return Array.from(
    { length: width * height },
    (_, i) => map[at(Math.floor(i / width), height) * cells + at(i % width, width)],
  );
}

/** How far from the shore the data can be spoilt, in metres. */
const SURF = 70;

/**
 * Elevation data is at its worst where land meets sea. Some of it holds the depth
 * of the sea bed, some carries hills on into the water, some drops hundreds of
 * metres right at the beach. The sea is level, and no beach lies below it.
 */
function levelSea(
  { width, height, values }: ElevationGrid,
  sea: boolean[],
  /** Metres between two posts. */
  post: number,
): number[] {
  const measured = values.filter((_, i) => sea[i]).sort((a, b) => a - b);
  if (!measured.length) return values;
  const share = (t: number) => measured[Math.floor(t * (measured.length - 1))];
  // Where the surface was measured it is flat, though not always at zero: the Caspian Sea is at -28 m.
  const level = share(0.8) - share(0.2) < 1 ? share(0.5) : 0;
  const out = values.map((v, i) => (sea[i] ? level : v));
  const reach = Math.ceil(SURF / post);
  const beach = values.flatMap((_, i) => {
    if (sea[i]) return [];
    for (let dz = -reach; dz <= reach; dz++)
      for (let dx = -reach; dx <= reach; dx++) {
        const [x, z] = [(i % width) + dx, Math.floor(i / width) + dz];
        if (x >= 0 && z >= 0 && x < width && z < height && sea[z * width + x]) return [i];
      }
    return [];
  });
  for (const i of beach) out[i] = Math.max(out[i], level);
  // With hills in the water the beach cannot be right either: it slopes down from the land behind.
  if (share(0.8) > level + 3)
    for (let round = 0; round < 100; round++)
      for (const i of beach) {
        const x = i % width;
        const around = [x ? i - 1 : i, x + 1 < width ? i + 1 : i, i - width, i + width];
        const known = around.filter((k) => k >= 0 && k < out.length);
        out[i] = known.reduce((sum, k) => sum + out[k], 0) / known.length;
      }
  return out;
}

/** Height of a building nobody measured, in metres. */
const USUAL_HEIGHT = 9;
/** Where roofs were in the data, bumps smaller than this many metres are what is left of them. */
const LEFTOVERS = 45;

/**
 * Many elevation models are measured from above and show a city's roofs as a
 * hill. How much of them is in this one can be read off the data: over the
 * length of a few blocks, does the ground rise and fall with the mapped
 * buildings? That share is taken out, and of the rest only the broad shape is
 * kept. Models of the bare ground show no such link and stay as they are.
 */
function withoutRoofs(
  grid: ElevationGrid,
  footprints: Footprint[],
  /** The map the footprints are drawn on, water marked as 1, and the ground it covers in metres. */
  map: number[],
  meters: number,
): ElevationGrid {
  const { width, height, values } = grid;
  const cells = Math.sqrt(map.length);
  const post = meters / (width - 1);
  const blur = (from: number[], spread: number, kind?: ArrayLike<unknown>) =>
    smoothElevation({ ...grid, values: from }, Math.round(2 * (spread / post) ** 2), kind).values;
  const roofs = new Array<number>(values.length).fill(0);
  for (const { ring, base, h = USUAL_HEIGHT } of footprints) {
    if (base) continue;
    const points = Array.from({ length: ring.length >> 1 }, (_, i): Point => [
      (ring[i * 2] / cells) * (width - 1),
      (ring[i * 2 + 1] / cells) * (height - 1),
    ]);
    const xs = points.map((p) => p[0]);
    const zs = points.map((p) => p[1]);
    for (
      let z = Math.max(0, Math.ceil(Math.min(...zs)));
      z <= Math.min(height - 1, Math.max(...zs));
      z++
    )
      for (
        let x = Math.max(0, Math.ceil(Math.min(...xs)));
        x <= Math.min(width - 1, Math.max(...xs));
        x++
      )
        if (insideRings(x, z, [points])) roofs[z * width + x] = Math.max(roofs[z * width + x], h);
  }
  const cover = blur(roofs, 30);
  const fine = (from: number[]) => {
    const broad = blur(from, 60);
    return from.map((v, i) => v - broad[i]);
  };
  const [roof, ground] = [fine(cover), fine(values)];
  const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  const link = dot(roof, ground) / Math.sqrt(dot(roof, roof) * dot(ground, ground));
  if (!(link > 0.25)) return grid;
  const share = Math.min(1.2, dot(roof, ground) / dot(roof, roof));
  // Land and water are evened out apart, so a river keeps its banks.
  const wet = atPosts(grid, map).map((cell) => cell === 1);
  return {
    ...grid,
    values: blur(
      values.map((v, i) => v - share * cover[i]),
      LEFTOVERS,
      wet,
    ),
  };
}

/** The ground a place is built on: data as it was measured, without its noise, its roofs and its false sea. */
export function groundFrom(
  measured: ElevationGrid,
  footprints: Footprint[],
  map: number[],
  sea: boolean[],
  meters: number,
): ElevationGrid {
  const wet = atPosts(measured, sea);
  const shore = levelSea(measured, wet, meters / (measured.width - 1));
  const passes = measured.source === 'terrain-tiles' ? 4 : 1;
  const bare = withoutRoofs(
    smoothElevation({ ...measured, values: shore }, passes),
    footprints,
    map,
    meters,
  );
  // Evening out the land has moved the sea as well.
  return { ...bare, values: bare.values.map((v, i) => (wet[i] ? shore[i] : v)) };
}

export async function fetchElevation(
  bbox: Bbox,
  signal?: AbortSignal,
): Promise<ElevationGrid | null> {
  for (const source of [fromTiles, fromOpenMeteo]) {
    try {
      return await source(bbox, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }
  return null;
}
