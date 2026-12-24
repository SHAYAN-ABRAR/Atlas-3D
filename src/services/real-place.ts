import { MAX_AREA_METERS, MIN_AREA_METERS, bboxAround, type LatLon } from '@/lib/geo';
import { clamp } from '@/lib/utils';
import type { GeoReference, MapAnalysis } from '@/types/world';
import { fetchElevation } from './elevation';
import {
  BUILDING,
  ROAD,
  VEGETATION,
  WATER,
  extractFootprints,
  extractRoadPaths,
  extractTrees,
  fetchOsm,
  rasterizeOsm,
} from './osm';

/** Grid cells per side for real places: about 5 m per cell at the default size. */
const PLACE_GRID = 192;

export interface PlaceRequest extends LatLon {
  sideMeters: number;
  name: string;
  address?: string;
  countryCode?: string;
  method: GeoReference['method'];
}

export interface BuiltPlace {
  analysis: MapAnalysis;
  /** Data that could not be loaded, in words for the user. */
  warnings: string[];
}

/** Lets the browser paint a status line between heavy steps. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Downloads a real place and turns it into a map analysis the generator can
 * build to scale. Missing elevation only flattens the ground; missing map data
 * throws with a message to show the user.
 */
export async function buildPlace(
  request: PlaceRequest,
  sourceName: string,
  onStatus?: (status: string) => void,
  signal?: AbortSignal,
): Promise<BuiltPlace> {
  const sideMeters = Math.round(clamp(request.sideMeters, MIN_AREA_METERS, MAX_AREA_METERS));
  const bbox = bboxAround(request, sideMeters);
  onStatus?.(`Downloading streets and buildings for ${request.name}…`);
  const [elements, elevation] = await Promise.all([
    fetchOsm(bbox, signal).catch((err) => {
      if (signal?.aborted) throw err;
      throw new Error('OpenStreetMap servers are busy right now. Try again in a minute.');
    }),
    fetchElevation(bbox, signal),
  ]);
  if (elements.length < 10)
    throw new Error(
      'OpenStreetMap has almost nothing mapped here. Try a larger area or a nearby town.',
    );

  onStatus?.('Reading footprints, streets and terrain…');
  await breathe();
  const cells = rasterizeOsm(elements, bbox, PLACE_GRID);
  const counts = [0, 0, 0, 0, 0];
  for (const c of cells) counts[c]++;
  const share = (cls: number) => counts[cls] / cells.length;
  await breathe();

  return {
    warnings: elevation ? [] : ['Elevation data could not be loaded, so the ground is flat.'],
    analysis: {
      width: PLACE_GRID,
      height: PLACE_GRID,
      cells,
      sourceName,
      location: request.name,
      source: 'osm',
      roadPaths: extractRoadPaths(elements, bbox, PLACE_GRID),
      footprints: extractFootprints(elements, bbox, PLACE_GRID),
      treePoints: extractTrees(elements, bbox, PLACE_GRID),
      ...(elevation ? { elevation } : {}),
      geo: {
        lat: request.lat,
        lon: request.lon,
        bbox,
        sideMeters,
        address: request.address,
        countryCode: request.countryCode,
        method: request.method,
      },
      coverage: {
        water: share(WATER),
        vegetation: share(VEGETATION),
        road: share(ROAD),
        building: share(BUILDING),
      },
    },
  };
}
