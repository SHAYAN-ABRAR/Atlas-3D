import type { LatLon } from '@/lib/geo';

/** Cameras that look straight down on what they photograph. */
const DRONE_MAKERS = /dji|autel|parrot|skydio|sensefly|yuneec/i;

/**
 * Reads the GPS position a drone stored in an aerial JPEG. Every other camera
 * is ignored on purpose: a phone photo of a paper map records where the photo
 * was taken, not the place on the map.
 */
export function readAerialGps(buffer: ArrayBuffer): LatLon | null {
  try {
    const view = new DataView(buffer);
    if (view.getUint16(0) !== 0xffd8) return null;
    let at = 2;
    while (at + 4 < view.byteLength) {
      const marker = view.getUint16(at);
      const length = view.getUint16(at + 2);
      if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966)
        return readTiff(view, at + 10);
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return null;
      at += 2 + length;
    }
  } catch {
    // Offsets that point outside the file.
  }
  return null;
}

function readTiff(view: DataView, start: number): LatLon | null {
  const little = view.getUint16(start) === 0x4949;
  const u16 = (o: number) => view.getUint16(start + o, little);
  const u32 = (o: number) => view.getUint32(start + o, little);
  const entries = (offset: number) => {
    const out = new Map<number, number>();
    for (let i = 0, n = u16(offset); i < n; i++)
      out.set(u16(offset + 2 + i * 12), offset + 2 + i * 12);
    return out;
  };
  const root = entries(u32(4));
  const makeEntry = root.get(0x010f);
  const gpsPointer = root.get(0x8825);
  if (makeEntry === undefined || gpsPointer === undefined) return null;
  const makeLength = u32(makeEntry + 4);
  const makeAt = makeLength > 4 ? u32(makeEntry + 8) : makeEntry + 8;
  let make = '';
  for (let i = 0; i < Math.min(makeLength, 40); i++)
    make += String.fromCharCode(view.getUint8(start + makeAt + i));
  if (!DRONE_MAKERS.test(make)) return null;
  const gps = entries(u32(gpsPointer + 8));
  const degrees = (tag: number, refTag: number, negative: string): number => {
    const entry = gps.get(tag);
    const ref = gps.get(refTag);
    if (entry === undefined || ref === undefined) return NaN;
    const base = u32(entry + 8);
    const part = (i: number) => u32(base + i * 8) / (u32(base + i * 8 + 4) || 1);
    const value = part(0) + part(1) / 60 + part(2) / 3600;
    return String.fromCharCode(view.getUint8(start + ref + 8)) === negative ? -value : value;
  };
  const lat = degrees(2, 1, 'S');
  const lon = degrees(4, 3, 'W');
  // Cameras without a fix write zeros.
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  return Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
