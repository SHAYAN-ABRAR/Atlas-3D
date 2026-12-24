import { HEIGHTFIELD_RES, WORLD_SIZE } from '@/config/constants';
import { clamp, hashText } from '@/lib/utils';
import type { GeneratedWorld, MapAnalysis, WorldState } from '@/types/world';
import { UNPAVED_STYLES, generateCity } from './city';
import { gradeRoads } from './grading';
import { buildHeightfield, makeSampler } from './heightfield';
import { buildPlaceHeightfield } from './place';
import { cutRoadbeds } from './road-profile';
import { generateVegetation } from './vegetation';

/**
 * Pure, deterministic world derivation. Cached so cosmetic changes
 * (lighting, materials, particles) never trigger a re-generation.
 */

const cache = new Map<string, GeneratedWorld>();
const CACHE_LIMIT = 6;

// A real place carries megabytes of footprints, so its key is a hash, worked out once.
const analysisKeys = new WeakMap<MapAnalysis, string>();

function analysisKey(analysis: MapAnalysis): string {
  let key = analysisKeys.get(analysis);
  if (key === undefined) {
    // Exact inputs avoid stale roads when two maps share a classified raster.
    const content = JSON.stringify([
      analysis.width,
      analysis.height,
      analysis.cells,
      analysis.roadPaths ?? null,
      analysis.coverage,
      analysis.geo ?? null,
      analysis.elevation ?? null,
      analysis.footprints ?? null,
      analysis.treePoints ?? null,
    ]);
    key = `${content.length}:${hashText(content)}`;
    analysisKeys.set(analysis, key);
  }
  return key;
}

function genKey(world: WorldState): string {
  const analysis = world.map.enabled ? world.map.analysis : null;
  return JSON.stringify([
    world.seed,
    world.terrain,
    world.water.enabled,
    world.city,
    world.roads,
    world.vegetation,
    analysis && analysisKey(analysis),
    analysis?.geo ? (world.map.exaggeration ?? 1) : null,
  ]);
}

/** About 4 m between ground samples for real places, however large they are. */
const placeResolution = (size: number) => clamp(Math.round(size / 4) + 1, HEIGHTFIELD_RES, 401);

export function generateWorld(world: WorldState): GeneratedWorld {
  const key = genKey(world);
  let generated = cache.get(key);
  // Refresh LRU position.
  if (generated) cache.delete(key);
  else generated = buildWorld(world, key);
  cache.set(key, generated);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return generated;
}

/** Generates without touching the cache, for previews that must not push out the open world. */
export function buildWorld(world: WorldState, key = genKey(world)): GeneratedWorld {
  const t0 = performance.now();
  const analysis = world.map.enabled ? world.map.analysis : null;
  const geo = analysis?.geo ?? null;
  const size = geo ? geo.sideMeters : WORLD_SIZE;
  const res = geo ? placeResolution(size) : HEIGHTFIELD_RES;

  const { heights, waterLevel, waterAt, apronAt, seaLevelOffset } = geo
    ? buildPlaceHeightfield(world, analysis!, res, size)
    : buildHeightfield(world, res, size);
  let sampler = makeSampler(heights, res, size);

  const { roads, polylines, centerlines, junctions, buildings } = generateCity(
    world,
    sampler,
    waterLevel,
    size,
  );

  const half = size / 2;
  const cell = size / (res - 1);

  const roadway = gradeRoads(heights, res, size, centerlines ?? polylines, {
    waterAt,
    waterEnabled: world.water.enabled,
    sidewalks: world.roads.sidewalks && !UNPAVED_STYLES.has(world.city.style),
  });
  sampler = makeSampler(heights, res, size);

  // Settle each building onto a flat pad so nothing floats or clips. Road
  // grading can pull shoreline lots down after placement — drop those
  // instead of leaving a building poking out of the water.
  const settled: typeof buildings = [];
  for (const b of buildings) {
    // Mapped buildings are really there, so they stay even on a shoreline.
    b.y = geo ? Math.max(sampler(b.x, b.z), waterAt(b.x, b.z) + 0.6) : sampler(b.x, b.z);
    if (!geo && b.y < waterLevel + 0.5) continue;
    settled.push(b);
    const rad = Math.max(b.w, b.d) * 0.72 + cell;
    const x0 = Math.max(0, Math.floor((b.x - rad + half) / cell));
    const x1 = Math.min(res - 1, Math.ceil((b.x + rad + half) / cell));
    const z0 = Math.max(0, Math.floor((b.z - rad + half) / cell));
    const z1 = Math.min(res - 1, Math.ceil((b.z + rad + half) / cell));
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const wx = -half + x * cell;
        const wz = -half + z * cell;
        const d = Math.hypot(wx - b.x, wz - b.z) / rad;
        if (d > 1) continue;
        const i = z * res + x;
        // Never lift the pavement of the street next door.
        const blend = 0.9 * (1 - d * d) * (1 - roadway[i]);
        heights[i] = heights[i] + (b.y - heights[i]) * blend;
      }
    }
  }
  sampler = makeSampler(heights, res, size);
  // Foundations reach the lowest ground under the building.
  for (const b of settled) {
    const c = Math.cos(b.rotation);
    const s = Math.sin(b.rotation);
    let low = b.y;
    for (const [lx, lz] of [
      [-b.w / 2, -b.d / 2],
      [b.w / 2, -b.d / 2],
      [b.w / 2, b.d / 2],
      [-b.w / 2, b.d / 2],
    ])
      low = Math.min(low, sampler(b.x + c * lx + s * lz, b.z - s * lx + c * lz));
    b.footing = low;
  }

  // Occupancy grid so trees keep clear of streets and lots.
  const OCC = geo ? clamp(Math.round(size / 2.5), 128, 640) : 128;
  const occ = new Uint8Array(OCC * OCC);
  const occScale = OCC / size;
  const mark = (x: number, z: number, r: number) => {
    const gx0 = Math.max(0, Math.floor((x - r + half) * occScale));
    const gx1 = Math.min(OCC - 1, Math.ceil((x + r + half) * occScale));
    const gz0 = Math.max(0, Math.floor((z - r + half) * occScale));
    const gz1 = Math.min(OCC - 1, Math.ceil((z + r + half) * occScale));
    for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) occ[gz * OCC + gx] = 1;
  };
  for (const b of settled) mark(b.x, b.z, Math.max(b.w, b.d) * 0.75 + 1.5);
  for (const r of roads) {
    const len = Math.hypot(r.bx - r.ax, r.bz - r.az);
    const steps = Math.max(1, Math.ceil(len / (size / OCC)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      mark(r.ax + (r.bx - r.ax) * t, r.az + (r.bz - r.az) * t, r.width * 0.5 + 2);
    }
  }
  const isOccupied = (x: number, z: number) => {
    const gx = Math.floor((x + half) * occScale);
    const gz = Math.floor((z + half) * occScale);
    if (gx < 0 || gz < 0 || gx >= OCC || gz >= OCC) return true;
    return occ[gz * OCC + gx] === 1;
  };

  const trees = generateVegetation(world, sampler, waterAt, size, isOccupied);

  // Stats
  let underwater = 0;
  for (let i = 0; i < heights.length; i++) {
    const x = -half + (i % res) * cell;
    const z = -half + Math.floor(i / res) * cell;
    if (heights[i] < waterAt(x, z)) underwater++;
  }
  let roadLength = 0;
  for (const r of roads) roadLength += Math.hypot(r.bx - r.ax, r.bz - r.az);
  let tallest = 0;
  for (const b of settled) tallest = Math.max(tallest, b.h);
  const landArea = size * size * (1 - underwater / heights.length);
  const greenCoverage = landArea > 0 ? Math.min(1, (trees.length * 30) / landArea) : 0;

  const generated: GeneratedWorld = {
    key,
    size,
    res,
    heights,
    waterLevel,
    roads,
    roadPolylines: polylines,
    junctions,
    buildings: settled,
    trees,
    heightAt: sampler,
    waterAt,
    apronAt,
    geo,
    seaLevelOffset,
    ms: 0,
    stats: {
      buildings: settled.length,
      tallestBuilding: tallest,
      trees: trees.length,
      roadLength,
      waterCoverage: underwater / heights.length,
      greenCoverage,
      // Averages measured from the finished meshes: the first buildings carry
      // every railing, and most trees stand far enough away to be simple.
      triangleEstimate:
        (res - 1) * (res - 1) * 2 +
        Math.min(settled.length, 260) * 740 +
        Math.max(0, settled.length - 260) * 200 +
        trees.length * 180 +
        roadLength * 16,
    },
  };

  cutRoadbeds(generated, world.water.enabled);
  generated.ms = performance.now() - t0;
  return generated;
}
