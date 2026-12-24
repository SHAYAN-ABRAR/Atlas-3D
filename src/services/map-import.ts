import { useChatStore } from '@/stores/chat-store';
import { useProjectStore, type WorldPatch } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import type { MapAnalysis, VegetationStyle } from '@/types/world';
import { putProject, saveLocal } from './db';
import { analyzeMapImage, fileToDataUrl } from './map-analysis';
import { buildPlace, type PlaceRequest } from './real-place';
import { isShareFile, readShareFile } from './share';

/** Everything that brings a map, a place or a project file into the studio. */

const UNTITLED = 'Untitled world';
const MAX_FILE_BYTES = 40 * 1024 * 1024;

const messageOf = (err: unknown) =>
  err instanceof Error && err.message ? err.message : String(err);

let running: AbortController | null = null;

/**
 * Runs one job at a time with its progress on screen. Starting another, or
 * pressing Cancel, abandons the first; its result is then thrown away.
 */
async function job(work: (status: (text: string) => void, signal: AbortSignal) => Promise<void>) {
  running?.abort();
  const controller = new AbortController();
  running = controller;
  const { log } = useProjectStore.getState();
  const status = (label: string) => {
    if (running !== controller) return;
    useUIStore.getState().set({ task: { label, cancel: () => controller.abort() } });
    log('info', label);
  };
  controller.signal.addEventListener('abort', () => {
    if (running !== controller) return;
    running = null;
    useUIStore.getState().set({ task: null });
    log('info', 'Import cancelled');
  });
  try {
    await work(status, controller.signal);
  } catch (err) {
    if (!controller.signal.aborted) log('error', messageOf(err));
  } finally {
    if (running === controller) {
      running = null;
      useUIStore.getState().set({ task: null });
    }
  }
}

/** Trees that would grow there: broadleaf in the tropics, conifers in the far north and south. */
const treesAt = (lat: number): VegetationStyle => {
  const from = Math.abs(lat);
  return from < 27 ? 'oak' : from > 56 ? 'pine' : 'mixed';
};

/** Puts an analyzed map into the open project as one undoable step. */
function applyAnalysis(analysis: MapAnalysis, warnings: string[], label: string) {
  const store = useProjectStore.getState();
  const { geo, coverage: c } = analysis;
  const patch: WorldPatch = {
    map: { enabled: true, analysis, exaggeration: 1 },
    ...(geo
      ? {
          city: { enabled: true },
          water: { enabled: true },
          vegetation: { enabled: true, style: treesAt(geo.lat) },
        }
      : {}),
  };
  store.updateWorld(patch, label);
  const name = analysis.location ?? analysis.sourceName.replace(/\.[^.]+$/, '');
  if (store.name === UNTITLED && name) store.setName(name);
  const percent = (v: number) => `${Math.round(v * 100)}%`;
  store.log(
    'success',
    geo
      ? `Built ${analysis.location} from OpenStreetMap, to scale`
      : `Built from the image: ${percent(c.water)} water, ${percent(c.vegetation)} green, ${percent(c.road)} streets, ${percent(c.building)} buildings`,
  );
  warnings.forEach((w) => store.log('warn', w));
}

/** Builds a real place into the open project. Errors go to the caller, which shows them. */
export async function buildRealPlace(
  request: PlaceRequest,
  onStatus: (text: string) => void,
  signal: AbortSignal,
) {
  const { analysis, warnings } = await buildPlace(request, request.name, onStatus, signal);
  if (signal.aborted) return;
  // A place picked on the map has no image behind it.
  useProjectStore.getState().setMapImage(null);
  applyAnalysis(analysis, warnings, `Build ${request.name}`);
}

/** Reads a map image into the open project. */
export function importMap(file: File) {
  return job(async (status, signal) => {
    if (!file.type.startsWith('image/'))
      throw new Error(
        `“${file.name}” is not an image. Use PNG, JPG or WEBP, or an .atlas3d project.`,
      );
    if (file.size > MAX_FILE_BYTES)
      throw new Error(`“${file.name}” is larger than 40 MB. Export a smaller copy and try again.`);
    status(`Opening “${file.name}”…`);
    const dataUrl = await fileToDataUrl(file);
    const { analysis, warnings } = await analyzeMapImage(dataUrl, file.name, status, signal);
    if (signal.aborted) return;
    useProjectStore.getState().setMapImage(dataUrl);
    applyAnalysis(analysis, warnings, `Import map ${file.name}`);
    useUIStore.getState().set({ leftTab: 'place' });
  });
}

/** Reads the project's stored map image again. */
export function reanalyzeMap() {
  return job(async (status, signal) => {
    const { mapImage, world } = useProjectStore.getState();
    if (!mapImage) return;
    status('Reading the map again…');
    const { analysis, warnings } = await analyzeMapImage(
      mapImage,
      world.map.analysis?.sourceName ?? 'map',
      status,
      signal,
    );
    if (!signal.aborted) applyAnalysis(analysis, warnings, 'Read map again');
  });
}

/** Opens a shared .atlas3d file as a project of its own. */
export function importProject(file: File) {
  return job(async (status, signal) => {
    status(`Opening “${file.name}”…`);
    const record = await readShareFile(file).catch(() => {
      throw new Error(`“${file.name}” is not a readable Atlas 3D project.`);
    });
    if (signal.aborted) return;
    await putProject(record);
    useProjectStore.getState().loadProject(record);
    saveLocal('current-project', record.id);
    useChatStore.getState().loadFor(record.id);
    useProjectStore.getState().log('success', `Opened ${record.name}`);
  });
}

export const importFile = (file: File) =>
  isShareFile(file) ? importProject(file) : importMap(file);
