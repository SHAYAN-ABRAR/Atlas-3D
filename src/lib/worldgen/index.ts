import { HEIGHTFIELD_RES, WORLD_SIZE } from '@/config/constants';
import { clamp, hashText } from '@/lib/utils';
import { SAND, WATER } from '@/lib/classify';
import { insideRings } from '@/lib/polygon';
import type { GeneratedWorld, GroundCut, MapAnalysis, WorldState } from '@/types/world';
import { generateCity } from './city';
import { closeCuts, steppedSampler } from './cuts';
import { YARD, gradeLots, gradeRoads, samplesAround } from './grading';
import { buildHeightfield, makeSampler, maskOf } from './heightfield';
import { along } from './near';
import { buildPlaceHeightfield, outlineOf } from './place';
import { PROMENADE, finishQuays, layQuays } from './quays';
import { cutRoadbeds, raiseWalls } from './road-profile';
import { generateVegetation } from './vegetation';
import { pavedGround } from './yards';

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

/** About 3 m between ground samples for real places, however large they are. */
const placeResolution = (size: number) => clamp(Math.round(size / 3) + 1, HEIGHTFIELD_RES, 481);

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
  const mapped = !!(geo ?? analysis?.footprints);
  const size = geo ? geo.sideMeters : WORLD_SIZE;
  const res = geo ? placeResolution(size) : HEIGHTFIELD_RES;

  const { heights, waterLevel, waterAt, apronAt, seaLevelOffset } = geo
    ? buildPlaceHeightfield(world, analysis!, res, size)
    : buildHeightfield(world, res, size);
  const grid = { heights, res, size };
  const cuts = new Map<number, GroundCut>();
  const sampler = steppedSampler(grid, cuts);

  const { roads, polylines, centerlines, junctions, buildings } = generateCity(
    world,
    sampler,
    waterLevel,
    size,
    waterAt,
  );

  const half = size / 2;
  const cell = size / (res - 1);
  const streets = centerlines ?? polylines;

  const locks = new Uint8Array(heights.length);
  const quays = world.water.enabled ? layQuays(grid, waterAt, streets, buildings, locks) : [];
  const natural = makeSampler(heights.slice(), res, size);
  const lots = buildings
    .filter((b) => !b.base)
    .map((b) => ({ b, near: samplesAround(grid, outlineOf(b), YARD) }));
  const built = new Uint8Array(heights.length);
  const covered = new Uint8Array(heights.length);
  for (const { near } of lots)
    for (const { k, distance } of near) {
      if (distance < 3.5) built[k] = 1;
      if (distance === 0) covered[k] = 1;
    }
  const roadway = gradeRoads(grid, streets, {
    waterAt,
    waterEnabled: world.water.enabled,
    junctions,
    locks,
    built,
  });

  // The ground floor lies level with the pavement at the front door. Road
  // grading can pull shoreline lots down after placement — drop those
  // instead of leaving a building poking out of the water.
  const settled = buildings.filter((b) => {
    const walls = outlineOf(b);
    const ground = walls.map(([x, z]) => sampler(x, z));
    const front = b.front ?? (mapped ? undefined : 0);
    const level =
      front === undefined
        ? ground.reduce((sum, y) => sum + y, 0) / ground.length
        : (ground[front] + ground[(front + 1) % ground.length]) / 2;
    // On a steep slope the hill hides two storeys at the back and no more.
    b.y = Math.max(level, Math.max(...ground) - 6);
    // Mapped buildings are really there, so they stay even on a shoreline.
    if (geo) b.y = Math.max(b.y, waterAt(b.x, b.z) + 0.6);
    return geo || b.y >= waterLevel + 0.5;
  });
  // What hangs above the ground belongs to the building below it.
  for (const b of settled)
    if (b.base) {
      const host = settled.find((o) => !o.base && insideRings(b.x, b.z, [outlineOf(o)]));
      b.y = host?.y ?? b.y;
    }
  const kept = new Set(settled);
  gradeLots(
    heights,
    lots.filter(({ b }) => kept.has(b)).map(({ b, near }) => ({ near, level: b.y })),
    roadway,
    locks,
  );
  finishQuays(grid, quays, roadway, built, cuts);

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
  // Quays keep the paving along the water clear.
  for (const { pts } of quays)
    pts.forEach((a, i) => {
      const b = pts[i + 1];
      if (!b) return;
      const by = PROMENADE / 2 / (Math.hypot(b.x - a.x, b.z - a.z) || 1);
      mark(a.x + (a.z - b.z) * by, a.z + (b.x - a.x) * by, PROMENADE / 2 + 0.6);
    });
  const isOccupied = (x: number, z: number) => {
    const gx = Math.floor((x + half) * occScale);
    const gz = Math.floor((z + half) * occScale);
    if (gx < 0 || gz < 0 || gx >= OCC || gz >= OCC) return true;
    return occ[gz * OCC + gx] === 1;
  };

  const sampleAt = (x: number, z: number) =>
    Math.round((z + half) / cell) * res + Math.round((x + half) / cell);
  // Nothing grows through a roof, wherever a map puts a tree.
  const trees = generateVegetation(world, sampler, waterAt, size, isOccupied, polylines).filter(
    ({ x, z }) => !covered[sampleAt(x, z)],
  );

  let sand: Float32Array | undefined;
  if (analysis?.cells.includes(SAND)) {
    const [beach, wet] = [SAND, WATER].map((cls) => maskOf(analysis, (c) => c === cls, 1));
    sand = heights.map((_, k) => {
      const gx = ((k % res) / (res - 1)) * analysis.width;
      const gz = (Math.floor(k / res) / (res - 1)) * analysis.height;
      // Down to the water's edge: only what lies on land counts.
      return Math.min(1, beach(gx, gz) / Math.max(0.15, 1 - wet(gx, gz)));
    });
  }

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
    cuts,
    quays,
    ...(mapped && {
      paved: pavedGround(
        grid,
        { covered, water: locks },
        { streets, quays },
        analysis!,
        world.seed,
      ),
    }),
    sand,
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

  raiseWalls(generated, world.water.enabled, natural);
  cutRoadbeds(generated, world.water.enabled);
  closeCuts(cuts, grid);
  for (const b of settled) {
    const walls = outlineOf(b);
    // Foundations reach the lowest ground along the walls.
    b.footing = along(walls, cell / 2, true).reduce(
      (low, { x, z }) => Math.min(low, sampler(x, z) - 0.1),
      b.y,
    );
    b.shopfronts = b.fronts?.filter((i) =>
      along([walls[i], walls[(i + 1) % walls.length]], 4).every(
        ({ x, z, dx, dz }) => Math.abs(sampler(x - dz * 1.5, z + dx * 1.5) - b.y) < 1.1,
      ),
    );
  }
  generated.ms = performance.now() - t0;
  return generated;
}
