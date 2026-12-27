# `map-analysis.worker.ts`

A Web Worker that reads the picture of a map off the main thread, so the UI never stutters
while an uploaded map is analyzed.

It is the background half of Atlas 3D's map-import pipeline. When you drop in a street map, a
plan, a drawing or an aerial photograph that cannot be matched to a real place, this worker
works out where its water, greenery, streets and buildings are. The generator then builds a
world on exactly those lines.

---

## What it does

The worker is deliberately thin. All the reading happens in one pure function,
[`readMap`](../lib/map-reading.ts), which the main-thread fallback calls as well, so results
are identical wherever the work runs:

```ts
import { readMap } from '@/lib/map-reading';

self.onmessage = (e: MessageEvent<{ data: Uint8ClampedArray }>) => {
  (self as unknown as Worker).postMessage(readMap(e.data.data));
};
```

`readMap` first decides what kind of picture it has. A drawing is made of a few flat inks; a
photograph is even nowhere but on calm water.

**Drawn maps** ([`map-inks.ts`](../lib/map-inks.ts))

1. Collect the inks, and find the connected patches of each.
2. Work out what each ink stands for. The bluest is water and the green ones are greenery. Long
   ribbons of one width are streets, the ink closest to bare paper is the ground, and compact
   patches that stand out from it are buildings.
3. Let letters, symbols and outlines take on whatever lies around them.
4. Follow the outline of every building patch, and square its walls up.

**Aerial photographs** ([`map-photo.ts`](../lib/map-photo.ts))

1. Remove the tint of haze and camera.
2. Find streets as lines along which the photo stays even while it changes across them.
3. Take calm dark patches for water, what is greener than the rest for plants, and rough bright
   areas for roofs.
4. Lay out buildings in rows along the streets where the roofs are, because a photo does not show
   where one roof ends and the next begins.

Both end in the same place: [`map-streets.ts`](../lib/map-streets.ts) thins the street pixels to
centerlines that share their junction points, follows streets on underneath the names printed over
them, and measures their widths. Water runs on under streets that have water on both sides, which
makes those streets bridges.

---

## Message protocol

| Direction | Message shape | Meaning |
|---|---|---|
| **In** (`postMessage` → worker) | `{ data: Uint8ClampedArray }` | RGBA pixels of the picture, 768 × 768 (`PICTURE` in `map-reading.ts`). |
| **Out** (worker → `onmessage`) | `MapReading` | `cells`, `roadPaths`, `footprints` and `treePoints`, as described below. |

| Field | Contents |
|---|---|
| `cells` | One class per cell of a 192 × 192 grid (`MAP_ANALYSIS_RES`), row by row: `0` terrain, `1` water, `2` vegetation, `3` road, `4` building. |
| `roadPaths` | Street centerlines with their widths. Streets that meet share the point where they do. |
| `footprints` | The walls of each building, with its courtyards. Left out when there are none. |
| `treePoints` | Trees standing in the woods. |

All positions are in cells of that grid. The worker keeps no state: the caller starts one per
analysis and terminates it when the result or an error arrives.

---

## How it fits in

```
uploaded image
      │
      ▼
analyzeMapImage()            (src/services/map-analysis.ts)
  ├─ find its position first  (src/services/geolocate.ts: coordinates, drone GPS or
  │        printed labels → build the real place; worker not involved)
  ├─ otherwise: cover-fit draw to a 768×768 canvas, read back RGBA
  ├─ readInWorker(data) ──► map-analysis.worker.ts ──► readMap()
  │        │
  │        └─ 30 s timeout / worker error ─┐
  │                                        ▼
  └─ catch ──────────────────► readMap() on the main thread   (fallback)
      │
      ▼
  coverage stats + reading → world generation
```

The [`analyzeMapImage`](../services/map-analysis.ts) service owns the lifecycle:

- **Timeout.** The worker gets **30 seconds**. A drawn map takes about one second on a laptop, a
  photograph about two.
- **Fallback.** Any worker failure (timeout, `onerror`, or an environment without workers) is
  caught, and the *same* `readMap` runs on the main thread. Analysis therefore always completes.
- **Cleanup.** The worker is `terminate()`d on success, error and timeout, so none outlives its
  analysis.

---

## Why a separate worker file

Bundlers (Next.js / Turbopack / webpack) turn

```ts
new Worker(new URL('../workers/map-analysis.worker.ts', import.meta.url));
```

into a self-contained worker bundle at build time. The `.worker.ts` file is that bundle's
entry point: it must not touch the DOM and may communicate only through `postMessage`. Both hold
here, since it imports a single pure function.

---

## Related files

| File | Role |
|---|---|
| [`src/lib/map-reading.ts`](../lib/map-reading.ts) | `readMap`: tells drawings from photographs, then turns either into grid, streets, outlines and trees. |
| [`src/lib/map-inks.ts`](../lib/map-inks.ts) | What the inks of a drawn map stand for. |
| [`src/lib/map-photo.ts`](../lib/map-photo.ts) | Water, plants, roofs and streets in an aerial photograph. |
| [`src/lib/map-streets.ts`](../lib/map-streets.ts) | Street pixels to joined centerlines. |
| [`src/lib/classify.ts`](../lib/classify.ts) | The numbers of the classes. |
| [`src/services/map-analysis.ts`](../services/map-analysis.ts) | Scales the image, drives the worker, computes coverage stats. |
| [`src/config/constants.ts`](../config/constants.ts) | `MAP_ANALYSIS_RES`, the resolution of the grid. |
| [`src/types/world.ts`](../types/world.ts) | `MapAnalysis`, the result type. |
