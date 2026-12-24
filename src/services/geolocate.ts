/**
 * Automatic map geolocation. Finds where an uploaded map is by, in order:
 * coordinates in its file name, GPS from an aerial photo, coordinates printed
 * on it, and the place labels burned into it. Labels are read on this machine
 * (tesseract.js), geocoded, and fitted against their pixel positions, which
 * gives the map's true scale and bounding box. The real place is then built
 * from OpenStreetMap and elevation data.
 *
 * Privacy: the image itself never leaves the machine — only the place-name
 * strings the OCR extracts are sent, as geocoding queries. Every step is
 * best-effort: any failure (no labels, offline, ambiguous location) makes
 * the caller fall back to pure pixel classification.
 */

import {
  DEFAULT_AREA_METERS,
  MAX_AREA_METERS,
  findCoordinates,
  fitLabels,
  haversineMeters,
  type LabelHit,
  type LatLon,
} from '@/lib/geo';
import { readAerialGps } from './exif';
import { describePoint, searchPlaces } from './geocode';
import { buildPlace, type BuiltPlace, type PlaceRequest } from './real-place';
import { readPrintedText, type PrintedLine } from './text-reader';

interface GeoPoint extends LatLon {
  name: string;
}

/* ------------------------------------------------------------------ */
/* OCR: extract candidate place names from the image                   */
/* ------------------------------------------------------------------ */

/** Downscale huge screenshots so OCR stays fast and accurate. */
async function ocrCanvas(dataUrl: string): Promise<HTMLCanvasElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('decode failed'));
    el.src = dataUrl;
  });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Strips OCR junk but keeps word structure. */
const cleanLabel = (raw: string) =>
  raw
    .replace(/[^A-Za-z0-9\s'&.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Score OCR lines for "looks like a place label" and return the best few. */
export function rankLabelCandidates(rawLines: string[], limit = 4): string[] {
  const seen = new Set<string>();
  const scored: { text: string; score: number }[] = [];
  for (const raw of rawLines) {
    const text = cleanLabel(raw);
    if (text.length < 5 || text.length > 48) continue;
    const letters = text.replace(/[^A-Za-z]/g, '').length;
    if (letters / text.length < 0.6) continue;
    const words = text.split(' ').filter((w) => w.length > 1);
    if (words.length < 2) continue; // single words geocode too ambiguously
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const capitalized = words.filter((w) => /^[A-Z]/.test(w)).length;
    const roadSuffix =
      /\b(rd|road|ave|avenue|st|street|lane|blvd|highway|bridge|park|market|school|college|university|hospital|station|mosque|temple|church|library|stadium|airport)\b/i.test(
        text,
      );
    const score = words.length * 2 + capitalized + (roadSuffix ? 3 : 0);
    scored.push({ text, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.text);
}

/* ------------------------------------------------------------------ */
/* From labels to a position                                           */
/* ------------------------------------------------------------------ */

/**
 * Geocodes the candidate labels and picks the tightest cluster: labels from
 * one screenshot must resolve near each other, so agreeing hits are trusted
 * and lone outliers (ambiguous names matched on the wrong continent) drop.
 * Returns the cluster centroid plus a ground-size estimate from its spread.
 */
export function consensus(points: GeoPoint[]): { center: GeoPoint; sideMeters: number } | null {
  if (points.length === 0) return null;
  let best: GeoPoint[] = [points[0]];
  for (const p of points) {
    const cluster = points.filter((q) => haversineMeters(p, q) < 6000);
    if (cluster.length > best.length) best = cluster;
  }
  if (points.length >= 2 && best.length < 2) return null; // all hits disagree — untrustworthy
  const center: GeoPoint = {
    lat: best.reduce((s, p) => s + p.lat, 0) / best.length,
    lon: best.reduce((s, p) => s + p.lon, 0) / best.length,
    name: best[0].name,
  };
  let spread = 0;
  for (const p of best) for (const q of best) spread = Math.max(spread, haversineMeters(p, q));
  // Labels cluster near the middle of a screenshot, so the visible ground
  // extent is comfortably larger than their spread.
  const sideMeters = best.length >= 2 ? Math.min(4000, Math.max(900, spread * 2.5)) : 1200;
  return { center, sideMeters };
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} took too long.`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Short human name: "Agargaon, Dhaka" instead of the full address chain. */
const shortName = (name: string, detail: string) =>
  [name, detail.split(',')[0]?.trim()].filter(Boolean).join(', ');

async function locateByLabels(
  canvas: HTMLCanvasElement,
  lines: PrintedLine[],
  onStatus?: (status: string) => void,
  signal?: AbortSignal,
): Promise<PlaceRequest | null> {
  const labels = rankLabelCandidates(
    lines.map((l) => l.text),
    6,
  );
  const hits: LabelHit[] = [];
  let near: LatLon | undefined;
  for (let i = 0; i < labels.length; i++) {
    onStatus?.(`Locating “${labels[i]}” (${i + 1} of ${labels.length})…`);
    const line = lines.find((l) => cleanLabel(l.text) === labels[i])!;
    try {
      const places = await searchPlaces(labels[i], signal, near);
      for (const p of places.slice(0, 4))
        hits.push({
          label: i,
          px: line.px,
          py: line.py,
          lat: p.lat,
          lon: p.lon,
          name: shortName(p.name, p.detail),
          countryCode: p.countryCode,
        });
    } catch (err) {
      if (signal?.aborted) throw err;
      // one bad label is fine — agreement between the others decides
    }
    // Two labels that agree fix the town; search the rest inside it.
    near ??= hits.find((a) =>
      hits.some((b) => b.label !== a.label && haversineMeters(a, b) < 6000),
    );
  }

  const fit = fitLabels(hits, canvas.width);
  if (fit) {
    const center = fit.at(canvas.width / 2, canvas.height / 2);
    return {
      ...center,
      sideMeters: fit.metersPerPixel * Math.min(canvas.width, canvas.height),
      name: fit.hits[0].name,
      countryCode: fit.hits[0].countryCode,
      method: 'labels',
    };
  }
  // Too few labels for a scale: trust the best match of each one.
  const area = consensus(hits.filter((h, i) => i === 0 || hits[i - 1].label !== h.label));
  if (!area) return null;
  return {
    lat: area.center.lat,
    lon: area.center.lon,
    sideMeters: area.sideMeters,
    name: area.center.name,
    countryCode: hits.find((h) => h.name === area.center.name)?.countryCode,
    method: 'labels',
  };
}

/* ------------------------------------------------------------------ */
/* Orchestration                                                       */
/* ------------------------------------------------------------------ */

async function namePoint(
  point: LatLon,
  method: PlaceRequest['method'],
  sideMeters: number,
  signal?: AbortSignal,
): Promise<PlaceRequest> {
  const place = await describePoint(point, signal);
  return {
    ...point,
    sideMeters,
    method,
    name: place
      ? shortName(place.name, place.detail)
      : `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`,
    address: place?.detail,
    countryCode: place?.countryCode,
  };
}

/**
 * The full pipeline. Resolves to null when the map cannot be confidently
 * located; throws when it can but its data fails to load (callers treat both
 * as "fall back to pixel classification").
 */
export async function locateMap(
  dataUrl: string,
  sourceName: string,
  onStatus?: (status: string) => void,
  signal?: AbortSignal,
): Promise<BuiltPlace | null> {
  if (typeof window === 'undefined' || !navigator.onLine) return null;

  let request: PlaceRequest | null = null;
  const inName = findCoordinates(sourceName);
  if (inName) request = await namePoint(inName, 'coordinates', DEFAULT_AREA_METERS, signal);
  if (!request && dataUrl.startsWith('data:image/jpeg')) {
    const gps = readAerialGps(await (await fetch(dataUrl)).arrayBuffer());
    if (gps) request = await namePoint(gps, 'photo', 400, signal);
  }
  if (!request) {
    onStatus?.('Reading place labels…');
    const canvas = await ocrCanvas(dataUrl);
    const lines = await withTimeout(readPrintedText(canvas), 45000, 'Reading its labels');
    signal?.throwIfAborted();
    const printed = lines.map((l) => findCoordinates(l.text)).find(Boolean);
    request = printed
      ? await namePoint(printed, 'coordinates', DEFAULT_AREA_METERS, signal)
      : await locateByLabels(canvas, lines, onStatus, signal);
  }
  if (!request) return null;

  const built = await buildPlace(request, sourceName, onStatus, signal);
  if (request.sideMeters > MAX_AREA_METERS * 1.05)
    built.warnings.push(
      `The map covers ${(request.sideMeters / 1000).toFixed(1)} km. The central ${MAX_AREA_METERS / 1000} km is built.`,
    );
  return built;
}
