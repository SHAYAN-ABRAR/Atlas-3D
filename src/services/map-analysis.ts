import { MAP_ANALYSIS_RES } from '@/config/constants';
import { classifyPixels } from '@/lib/classify';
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

function classifyInWorker(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  factor: number,
): Promise<number[]> {
  return new Promise((resolve, reject) => {
    try {
      const worker = new Worker(new URL('../workers/map-analysis.worker.ts', import.meta.url));
      const timeout = setTimeout(() => {
        worker.terminate();
        reject(new Error('worker timeout'));
      }, 4000);
      worker.onmessage = (e: MessageEvent<{ cells: number[] }>) => {
        clearTimeout(timeout);
        worker.terminate();
        resolve(e.data.cells);
      };
      worker.onerror = () => {
        clearTimeout(timeout);
        worker.terminate();
        reject(new Error('worker failed'));
      };
      worker.postMessage({ data, width, height, factor });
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
  const res = MAP_ANALYSIS_RES;
  // Classify from oversampled pixels so per-cell texture can tell smooth
  // water apart from photographed rooftops.
  const OVERSAMPLE = 4;
  const px = res * OVERSAMPLE;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable');

  // Cover-fit so aspect ratio doesn't skew classification.
  const scale = Math.max(px / img.width, px / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, (px - dw) / 2, (px - dh) / 2, dw, dh);
  const { data } = ctx.getImageData(0, 0, px, px);

  let cells: number[];
  try {
    cells = await classifyInWorker(data, px, px, OVERSAMPLE);
  } catch {
    cells = classifyPixels(data, px, px, OVERSAMPLE); // main-thread fallback
  }

  const counts = [0, 0, 0, 0, 0];
  for (const c of cells) counts[c]++;
  const total = cells.length;

  return {
    width: res,
    height: res,
    cells,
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
