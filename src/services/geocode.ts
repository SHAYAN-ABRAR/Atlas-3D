import { DEFAULT_AREA_METERS, MAX_AREA_METERS, metersPerDegree, type LatLon } from '@/lib/geo';
import { clamp } from '@/lib/utils';
import { loadLocal, saveLocal } from './db';

/**
 * Place search over a Nominatim server. The public one allows one request per
 * second for the whole site, forbids search-as-you-type, and wants results
 * cached: https://operations.osmfoundation.org/policies/nominatim/
 * So searches run only when submitted, wait their turn, and are remembered.
 * Set NEXT_PUBLIC_GEOCODER_URL to use another server, or "off" to disable it.
 */
const GEOCODER = process.env.NEXT_PUBLIC_GEOCODER_URL || 'https://nominatim.openstreetmap.org';
const REQUEST_GAP_MS = 1100;
const CACHE_KEY = 'geocode-cache';
const CACHE_LIMIT = 60;

export const geocoderEnabled = GEOCODER !== 'off';

export interface Place extends LatLon {
  id: string;
  name: string;
  /** The rest of the address. */
  detail: string;
  countryCode?: string;
  /** Ground size that frames the place well. */
  sideMeters: number;
}

interface NominatimHit {
  place_id?: number;
  lat: string;
  lon: string;
  name?: string;
  display_name: string;
  boundingbox?: [string, string, string, string];
  address?: { country_code?: string };
  error?: string;
}

function toPlace(hit: NominatimHit): Place {
  const parts = hit.display_name.split(',').map((s) => s.trim());
  const name = hit.name || parts[0];
  const lat = parseFloat(hit.lat);
  let sideMeters = DEFAULT_AREA_METERS;
  if (hit.boundingbox) {
    const [south, north, west, east] = hit.boundingbox.map(parseFloat);
    const per = metersPerDegree(lat);
    const extent = Math.max((north - south) * per.lat, (east - west) * per.lon);
    sideMeters = Math.round(clamp(extent * 1.6, 500, MAX_AREA_METERS) / 50) * 50;
  }
  return {
    id: String(hit.place_id ?? hit.display_name),
    name,
    detail: parts.filter((p, i) => !(i === 0 && p === name)).join(', '),
    lat,
    lon: parseFloat(hit.lon),
    countryCode: hit.address?.country_code,
    sideMeters,
  };
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });

let nextSlot = 0;

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (!geocoderEnabled)
    throw new Error('Place search is turned off on this site. Paste coordinates instead.');
  const now = Date.now();
  const startAt = Math.max(now, nextSlot);
  nextSlot = startAt + REQUEST_GAP_MS;
  if (startAt > now) await wait(startAt - now, signal);
  let res: Response;
  try {
    res = await fetch(`${GEOCODER}${path}`, { headers: { Accept: 'application/json' }, signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error(
      'Place search could not be reached. Check your connection, or paste coordinates.',
    );
  }
  if (!res.ok)
    throw new Error(
      'Place search is busy. Wait a few seconds and try again, or paste coordinates.',
    );
  return (await res.json()) as T;
}

type Cache = Record<string, { at: number; places: Place[] }>;

/** Searches by name. With `near`, only within about 6 km of that point. */
export async function searchPlaces(
  query: string,
  signal?: AbortSignal,
  near?: LatLon,
): Promise<Place[]> {
  const text = query.trim().replace(/\s+/g, ' ');
  if (!text) return [];
  const box = near
    ? [near.lon - 0.06, near.lat + 0.06, near.lon + 0.06, near.lat - 0.06]
        .map((v) => v.toFixed(2))
        .join(',')
    : '';
  const key = text.toLowerCase() + (box && `@${box}`);
  const cache = loadLocal<Cache>(CACHE_KEY, {});
  if (cache[key]) return cache[key].places;
  const hits = await request<NominatimHit[]>(
    `/search?format=jsonv2&addressdetails=1&limit=6&q=${encodeURIComponent(text)}` +
      (box && `&viewbox=${box}&bounded=1`),
    signal,
  );
  const places = hits.map(toPlace).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const entries = Object.entries({
    ...loadLocal<Cache>(CACHE_KEY, {}),
    [key]: { at: Date.now(), places },
  });
  entries.sort((a, b) => b[1].at - a[1].at);
  saveLocal(CACHE_KEY, Object.fromEntries(entries.slice(0, CACHE_LIMIT)));
  return places;
}

/** What a point is called. Null when it has no name or the service is down: a name is optional. */
export async function describePoint(point: LatLon, signal?: AbortSignal): Promise<Place | null> {
  try {
    const hit = await request<NominatimHit>(
      `/reverse?format=jsonv2&addressdetails=1&zoom=16&lat=${point.lat}&lon=${point.lon}`,
      signal,
    );
    return hit.error ? null : { ...toPlace(hit), lat: point.lat, lon: point.lon };
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}
