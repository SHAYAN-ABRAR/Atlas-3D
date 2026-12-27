import { MAP_ANALYSIS_RES } from '@/config/constants';
import { PICTURE, readMap, type MapReading } from '@/lib/map-reading';
import type { MapAnalysis } from '@/types/world';
import type { BuiltPlace } from './real-place';

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error('This file is not an image the browser can open. Use PNG, JPG or WEBP.'));
    img.src = src;
  });
}

function readInWorker(data: Uint8ClampedArray): Promise<MapReading> {
  return new Promise((resolve, reject) => {
    try {
      const worker = new Worker(new URL('../workers/map-analysis.worker.ts', import.meta.url));
      const timeout = setTimeout(() => {
        worker.terminate();
        reject(new Error('worker timeout'));
      }, 30000);
      worker.onmessage = (e: MessageEvent<MapReading>) => {
        clearTimeout(timeout);
        worker.terminate();
        resolve(e.data);
      };
      worker.onerror = () => {
        clearTimeout(timeout);
        worker.terminate();
        reject(new Error('worker failed'));
      };
      worker.postMessage({ data });
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Turns an uploaded map into something the generator can build. First tries to
 * work out where on Earth it is, and builds that place from real data. When
 * nothing in the image says where it is, or its data cannot be loaded, the
 * image's own colors are read on this device instead.
 */
export async function analyzeMapImage(
  dataUrl: string,
  sourceName: string,
  onStatus?: (status: string) => void,
  signal?: AbortSignal,
): Promise<BuiltPlace> {
  const warnings: string[] = [];
  try {
    const { locateMap } = await import('./geolocate');
    const located = await locateMap(dataUrl, sourceName, onStatus, signal);
    if (located) return located;
  } catch (err) {
    if (signal?.aborted) throw err;
    warnings.push(
      `This map could not be matched to a real place. ${err instanceof Error ? err.message : ''} It was built from its colors instead.`.replace(
        /\s+/g,
        ' ',
      ),
    );
  }
  onStatus?.('Reading water, streets and buildings from the image…');
  return { analysis: await classifyMapImage(dataUrl, sourceName), warnings };
}

/** Pure on-device pixel classification (the offline path). */
export async function classifyMapImage(dataUrl: string, sourceName: string): Promise<MapAnalysis> {
  const img = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = PICTURE;
  canvas.height = PICTURE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable');
  // Large scans shrink a lot; without this their thin lines break up.
  ctx.imageSmoothingQuality = 'high';

  // Cover-fit so aspect ratio doesn't skew classification.
  const scale = Math.max(PICTURE / img.width, PICTURE / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, (PICTURE - dw) / 2, (PICTURE - dh) / 2, dw, dh);
  const { data } = ctx.getImageData(0, 0, PICTURE, PICTURE);

  // Without a worker the page waits a moment instead.
  const reading = await readInWorker(data).catch(() => readMap(data));

  const counts = [0, 0, 0, 0, 0];
  for (const c of reading.cells) counts[c]++;
  const total = reading.cells.length;

  return {
    width: MAP_ANALYSIS_RES,
    height: MAP_ANALYSIS_RES,
    ...reading,
    sourceName,
    source: 'classifier',
    coverage: {
      water: counts[1] / total,
      vegetation: counts[2] / total,
      road: counts[3] / total,
      building: counts[4] / total,
    },
  };
}
