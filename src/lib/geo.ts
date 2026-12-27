/** Coordinates, projections and map fitting. Pure functions, no network. */

export interface LatLon {
  lat: number;
  lon: number;
}

/** [south, west, north, east] in degrees. */
export type Bbox = [number, number, number, number];

/** Real places build at one unit per metre, so this also bounds the world size. */
export const MIN_AREA_METERS = 300;
export const MAX_AREA_METERS = 1600;
export const DEFAULT_AREA_METERS = 900;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Metres per degree at a latitude, WGS84 ellipsoid series. */
export function metersPerDegree(lat: number): { lat: number; lon: number } {
  const p = rad(lat);
  return {
    lat: 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p),
    lon: 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p) + 0.118 * Math.cos(5 * p),
  };
}

/** Square of ground centred on a point. */
export function bboxAround(center: LatLon, sideMeters: number): Bbox {
  const per = metersPerDegree(center.lat);
  const dLat = sideMeters / 2 / per.lat;
  const dLon = sideMeters / 2 / per.lon;
  return [center.lat - dLat, center.lon - dLon, center.lat + dLat, center.lon + dLon];
}

export function haversineMeters(a: LatLon, b: LatLon): number {
  const s =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(s));
}

/* ------------------------------------------------------------------ */
/* Reading coordinates people paste                                    */
/* ------------------------------------------------------------------ */

const valid = (lat: number, lon: number): LatLon | null =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 85 && Math.abs(lon) <= 180
    ? { lat, lon }
    : null;

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';

/**
 * Accepts decimal degrees, degrees-minutes-seconds, geo: URIs and links from
 * Google Maps, Apple Maps, Bing or OpenStreetMap. Returns null for place names.
 */
export function parseCoordinates(input: string): LatLon | null {
  const text = input.trim();
  const links: [RegExp, 'latlon' | 'zoomlatlon'][] = [
    [new RegExp(`!3d${NUM}!4d${NUM}`), 'latlon'],
    [new RegExp(`@${NUM},${NUM}`), 'latlon'],
    [new RegExp(`#map=\\d+(?:\\.\\d+)?/${NUM}/${NUM}`), 'zoomlatlon'],
    [new RegExp(`[?&](?:q|ll|center|query|cp|sll)=${NUM}(?:,|%2C|~)${NUM}`, 'i'), 'latlon'],
    [new RegExp(`^geo:${NUM},${NUM}`, 'i'), 'latlon'],
  ];
  for (const [pattern] of links) {
    const m = text.match(pattern);
    if (m) return valid(parseFloat(m[1]), parseFloat(m[2]));
  }

  // 23°46'39.5"N 90°22'30.4"E, minutes and seconds optional.
  const dms = Array.from(
    text.matchAll(
      /(\d{1,3}(?:\.\d+)?)\s*°\s*(?:(\d{1,2}(?:\.\d+)?)\s*['′’]\s*)?(?:(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|'')\s*)?([NSEW])/gi,
    ),
  );
  if (dms.length === 2) {
    let lat = NaN;
    let lon = NaN;
    for (const [, d, m, s, hemisphere] of dms) {
      const h = hemisphere.toUpperCase();
      const value =
        (parseFloat(d) + parseFloat(m ?? '0') / 60 + parseFloat(s ?? '0') / 3600) *
        (h === 'S' || h === 'W' ? -1 : 1);
      if (h === 'N' || h === 'S') lat = value;
      else lon = value;
    }
    return valid(lat, lon);
  }

  const plain = text.match(
    new RegExp(`^${NUM}\\s*°?\\s*([NS])?\\s*[,; ]\\s*${NUM}\\s*°?\\s*([EW])?$`, 'i'),
  );
  if (plain) {
    const lat = parseFloat(plain[1]) * (plain[2]?.toUpperCase() === 'S' ? -1 : 1);
    const lon = parseFloat(plain[3]) * (plain[4]?.toUpperCase() === 'W' ? -1 : 1);
    return valid(lat, lon);
  }
  return null;
}

/** Coordinates written into a file name or OCR text, such as `site_23.7777_90.3751.png`. */
export function findCoordinates(text: string): LatLon | null {
  const m = text.match(/(-?\d{1,2}\.\d{3,})[\s,;_°NS]+(-?\d{1,3}\.\d{3,})/i);
  return m ? valid(parseFloat(m[1]), parseFloat(m[2])) : null;
}

export function formatLatLon(lat: number, lon: number, digits = 5): string {
  const part = (v: number, pos: string, neg: string) =>
    `${Math.abs(v).toFixed(digits)}° ${v < 0 ? neg : pos}`;
  return `${part(lat, 'N', 'S')}, ${part(lon, 'E', 'W')}`;
}

/** World units (x east, z south, origin at the centre) back to degrees. */
export function worldToLatLon(center: LatLon, x: number, z: number): LatLon {
  const per = metersPerDegree(center.lat);
  return { lat: center.lat - z / per.lat, lon: center.lon + x / per.lon };
}

/* ------------------------------------------------------------------ */
/* Web Mercator tiles                                                  */
/* ------------------------------------------------------------------ */

/** Fractional tile position. */
export function toTile({ lat, lon }: LatLon, zoom: number): { x: number; y: number } {
  const n = 2 ** zoom;
  const s = Math.sin(rad(Math.max(-85.0511, Math.min(85.0511, lat))));
  return {
    x: ((lon + 180) / 360) * n,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n,
  };
}

export function fromTile(x: number, y: number, zoom: number): LatLon {
  const n = 2 ** zoom;
  return {
    lon: (x / n) * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI,
  };
}

/** Ground metres covered by one 256 px tile pixel. */
export const metersPerPixel = (lat: number, zoom: number) =>
  (156543.03392 * Math.cos(rad(lat))) / 2 ** zoom;

/* ------------------------------------------------------------------ */
/* Fitting a map image to the ground                                   */
/* ------------------------------------------------------------------ */

export interface LabelHit extends LatLon {
  /** Which label this is a reading of. One label can match several places. */
  label: number;
  /** Label centre in image pixels. */
  px: number;
  py: number;
  name: string;
  countryCode?: string;
}

export interface ImageFit {
  metersPerPixel: number;
  /** Ground position of an image pixel. */
  at: (px: number, py: number) => LatLon;
  hits: LabelHit[];
}

/**
 * Finds the north-up scale and offset that put the most labels where the
 * geocoder says they are. Every pair of labels proposes a fit; the one that
 * agrees with the most labels wins, then least squares refines it. Labels
 * matched to the wrong town disagree with everyone else and drop out.
 */
export function fitLabels(hits: LabelHit[], imageWidth: number): ImageFit | null {
  if (hits.length < 2) return null;
  const origin = hits[0];
  const per = metersPerDegree(origin.lat);
  const ground = hits.map((h) => ({
    x: (h.lon - origin.lon) * per.lon,
    y: (origin.lat - h.lat) * per.lat,
  }));

  let best: { inliers: number[]; error: number } | null = null;
  for (let i = 0; i < hits.length; i++) {
    for (let j = i + 1; j < hits.length; j++) {
      if (hits[i].label === hits[j].label) continue;
      const dpx = hits[j].px - hits[i].px;
      const dpy = hits[j].py - hits[i].py;
      const pixels = Math.hypot(dpx, dpy);
      const gx = ground[j].x - ground[i].x;
      const gy = ground[j].y - ground[i].y;
      const meters = Math.hypot(gx, gy);
      if (pixels < imageWidth * 0.08 || meters < 40) continue;
      // Maps are north-up: the pixel and ground directions must agree.
      if ((dpx * gx + dpy * gy) / (pixels * meters) < 0.94) continue;
      const scale = meters / pixels;
      const width = scale * imageWidth;
      if (width < 120 || width > 60000) continue;
      const tx = (ground[i].x + ground[j].x) / 2 - (scale * (hits[i].px + hits[j].px)) / 2;
      const ty = (ground[i].y + ground[j].y) / 2 - (scale * (hits[i].py + hits[j].py)) / 2;
      const tolerance = Math.max(45, width * 0.07);
      const closest = new Map<number, { index: number; residual: number }>();
      hits.forEach((h, k) => {
        const residual = Math.hypot(
          ground[k].x - tx - scale * h.px,
          ground[k].y - ty - scale * h.py,
        );
        const current = closest.get(h.label);
        if (residual < tolerance && (!current || residual < current.residual))
          closest.set(h.label, { index: k, residual });
      });
      const inliers = Array.from(closest.values());
      const error = inliers.reduce((sum, v) => sum + v.residual, 0) / (inliers.length || 1);
      if (
        !best ||
        inliers.length > best.inliers.length ||
        (inliers.length === best.inliers.length && error < best.error)
      )
        best = { inliers: inliers.map((v) => v.index), error };
    }
  }
  if (!best || best.inliers.length < 2) return null;

  const used = best.inliers;
  const mean = (f: (k: number) => number) => used.reduce((s, k) => s + f(k), 0) / used.length;
  const mpx = mean((k) => hits[k].px);
  const mpy = mean((k) => hits[k].py);
  const mx = mean((k) => ground[k].x);
  const my = mean((k) => ground[k].y);
  let num = 0;
  let den = 0;
  for (const k of used) {
    const dx = hits[k].px - mpx;
    const dy = hits[k].py - mpy;
    num += dx * (ground[k].x - mx) + dy * (ground[k].y - my);
    den += dx * dx + dy * dy;
  }
  const scale = num / den;
  if (!(scale > 0)) return null;
  return {
    metersPerPixel: scale,
    hits: used.map((k) => hits[k]),
    at: (px, py) => ({
      lat: origin.lat - (my + scale * (py - mpy)) / per.lat,
      lon: origin.lon + (mx + scale * (px - mpx)) / per.lon,
    }),
  };
}

/* ------------------------------------------------------------------ */

const LEFT_HAND_TRAFFIC = new Set(
  (
    'ag ai au bb bd bm bn bs bt bw cy dm fj fk gb gd gg gy hk id ie im in je jm jp ke ki kn ky lc lk ls ' +
    'mo ms mt mu mv mw my mz na np nr nz pg pk sb sc sg sh sr sz tc th tl to tt tv tz ug vc vg vi ws za zm zw'
  ).split(' '),
);

export const drivesOnLeft = (countryCode?: string) =>
  !!countryCode && LEFT_HAND_TRAFFIC.has(countryCode.toLowerCase());

/** Where the line between opposite directions is yellow. It is white in most other countries. */
const YELLOW_LINES = new Set(
  'ar bo br ca cn co cr do ec gt hn kr mx ni no pa pe ph pr py sv th tw us uy ve vn'.split(' '),
);

/** Invented streets, which have no country, get yellow lines too. */
export const yellowCentreLines = (countryCode?: string) =>
  !countryCode || YELLOW_LINES.has(countryCode.toLowerCase());
