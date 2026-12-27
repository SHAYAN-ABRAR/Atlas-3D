import { readMap } from '@/lib/map-reading';

/** Reads the pixels of a map off the main thread. */
self.onmessage = (e: MessageEvent<{ data: Uint8ClampedArray }>) => {
  (self as unknown as Worker).postMessage(readMap(e.data.data));
};
