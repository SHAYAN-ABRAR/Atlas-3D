import { metersPerPixel, toTile, type Bbox } from '@/lib/geo';
import { clamp } from '@/lib/utils';
import type { ElevationGrid } from '@/types/world';

/**
 * Ground elevation for a square of ground. AWS Terrain Tiles first (global,
 * about 30 m detail), then the coarser Open-Meteo elevation API. Resolves to
 * null when both fail: the caller then builds on flat ground.
 */

const TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const OPEN_METEO = 'https://api.open-meteo.com/v1/elevation';
const GRID = 65;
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
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const at = toTile(
        {
          lat: north + ((south - north) * row) / (GRID - 1),
          lon: west + ((east - west) * col) / (GRID - 1),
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
  return { width: GRID, height: GRID, values, source: 'terrain-tiles' };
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
 * Elevation models see rooftops and tree crowns as ground. A light blur turns
 * that noise back into the terrain underneath without flattening real slopes.
 */
export function smoothElevation(grid: ElevationGrid, passes: number): ElevationGrid {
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

export async function fetchElevation(
  bbox: Bbox,
  signal?: AbortSignal,
): Promise<ElevationGrid | null> {
  for (const [source, passes] of [
    [fromTiles, 4],
    [fromOpenMeteo, 1],
  ] as const) {
    try {
      return smoothElevation(await source(bbox, signal), passes);
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }
  return null;
}
