import { VEGETATION_STYLES } from '@/config/constants';
import { SAND, TERRAIN, VEGETATION } from '@/lib/classify';
import { SimplexNoise } from '@/lib/noise';
import { mulberry32 } from '@/lib/rng';
import { lerp } from '@/lib/utils';
import type { Point } from '@/lib/polygon';
import type { GeneratedWorld, RoadPolyline, TreeInstance, WorldState } from '@/types/world';
import { along, scatter } from './near';
import { groundsOf } from './regions';

type Sampler = (x: number, z: number) => number;

/** Trunks stand at least this far from the edge of a carriageway. */
const VERGE = 0.7;

/**
 * Widths of mapped streets are often estimates, so a tree beside one can end up
 * in its lane. Moves it over to the curb, or gives up where streets meet.
 */
function curbside(streets: RoadPolyline[]): (at: Point) => Point | null {
  const spots = streets
    .filter((street) => street.deck === undefined && !street.foot)
    .flatMap((street) =>
      along(street.pts, 2).map((spot) => ({ ...spot, clear: street.width / 2 + VERGE })),
    );
  const near = scatter(spots, Math.max(12, ...spots.map((spot) => spot.clear + 2)));
  return ([x, z]) => {
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const spot of near(x, z)) {
        const ahead = (x - spot.x) * spot.dx + (z - spot.z) * spot.dz;
        const off = (z - spot.z) * spot.dx - (x - spot.x) * spot.dz;
        const push = spot.clear - Math.abs(off);
        if (Math.abs(ahead) > 1.2 || push < 0.01) continue;
        x -= spot.dz * push * (Math.sign(off) || 1);
        z += spot.dx * push * (Math.sign(off) || 1);
        moved = true;
      }
      if (!moved) return [x, z];
    }
    return null;
  };
}

export function generateVegetation(
  world: WorldState,
  sampler: Sampler,
  waterAt: Sampler,
  size: number,
  isOccupied: (x: number, z: number) => boolean,
  streets: RoadPolyline[],
): TreeInstance[] {
  if (!world.vegetation.enabled || world.vegetation.density <= 0.01) return [];

  const trees: TreeInstance[] = [];
  const rng = mulberry32(world.seed ^ 0x7f4a7c15);
  const mask = new SimplexNoise(world.seed ^ 0x1234abcd);
  const styleDef = VEGETATION_STYLES[world.vegetation.style];
  const density = world.vegetation.density;
  const spacing = lerp(17, 6.5, density);
  const threshold = lerp(0.42, -0.38, density);
  const half = size / 2 - 4;
  const analysis = world.map.enabled ? world.map.analysis : null;
  const maxTrees = 9000;
  // A mixed planting on a real place is what grows there.
  const mixed = world.vegetation.style === 'mixed';
  const local = mixed && analysis?.geo ? groundsOf(analysis.geo) : null;
  const kindAt = (x: number, z: number): TreeInstance['kind'] => {
    if (rng() >= (local ? local.accent : styleDef.coniferBias)) return 1;
    // Conifers carry branches down to the ground, so streets are lined with other trees.
    const street = [7, -7].some((by) => isOccupied(x + by, z) || isOccupied(x, z + by));
    return mixed && !local?.palms && street ? 1 : 0;
  };

  // Trees somebody mapped stand where they are.
  const mapped = analysis?.treePoints ?? [];
  const placed = curbside(mapped.length ? streets : []);
  for (const [gx, gz] of mapped) {
    const at = placed([(gx / analysis!.width - 0.5) * size, (gz / analysis!.height - 0.5) * size]);
    if (!at) continue;
    const [x, z] = at;
    const y = sampler(x, z);
    if (y < waterAt(x, z) + 0.2) continue;
    const onBeach = analysis!.cells[Math.floor(gz) * analysis!.width + Math.floor(gx)] === SAND;
    trees.push({
      x,
      z,
      y,
      scale: lerp(styleDef.scale[0], styleDef.scale[1], rng()),
      kind: onBeach && local?.palms ? 0 : kindAt(x, z),
      tint: rng(),
    });
  }

  for (let z = -half; z < half; z += spacing) {
    for (let x = -half; x < half; x += spacing) {
      const px = x + (rng() - 0.5) * spacing * 0.9;
      const pz = z + (rng() - 0.5) * spacing * 0.9;

      let m = mask.fbm((px / size) * 5, (pz / size) * 5, 3);
      if (analysis) {
        const mx = Math.floor(((px + size / 2) / size) * analysis.width);
        const mz = Math.floor(((pz + size / 2) / size) * analysis.height);
        const cls =
          mx >= 0 && mz >= 0 && mx < analysis.width && mz < analysis.height
            ? analysis.cells[mz * analysis.width + mx]
            : 0;
        if (cls === VEGETATION) m += 0.8;
        // Open ground on a map is mostly yards and fields, not woodland.
        else if (cls === TERRAIN) m -= 0.3;
        else continue;
      }
      if (m < threshold) continue;

      const y = sampler(px, pz);
      if (y < waterAt(px, pz) + 0.7) continue;
      const slope = Math.abs(sampler(px + 2.5, pz) - y) + Math.abs(sampler(px, pz + 2.5) - y);
      if (slope > 3.4) continue;
      if (isOccupied(px, pz)) continue;

      trees.push({
        x: px,
        z: pz,
        y,
        scale: lerp(styleDef.scale[0], styleDef.scale[1], rng()),
        kind: kindAt(px, pz),
        tint: rng(),
      });
      if (trees.length >= maxTrees) return trees;
    }
  }
  return trees;
}

/** How far past the map's edge woods grow, in map widths. */
const WOODS_REACH = 1.15;

/**
 * Woods and hedgerow trees on the land around an invented world. Scenery only:
 * they belong to no lot, count in no statistic and are left out of exports.
 * The land around a real place stays bare, because nothing is known about it.
 */
export function surroundingTrees(gen: GeneratedWorld, world: WorldState): TreeInstance[] {
  if (gen.geo || !world.vegetation.enabled || world.vegetation.density <= 0.01) return [];
  const trees: TreeInstance[] = [];
  const rng = mulberry32(world.seed ^ 0x3c6ef372);
  const mask = new SimplexNoise(world.seed ^ 0x1234abcd);
  const styleDef = VEGETATION_STYLES[world.vegetation.style];
  const { density } = world.vegetation;
  const half = gen.size / 2;
  const reach = half + gen.size * WOODS_REACH;
  const spacing = lerp(21, 12, density);
  for (let z = -reach; z < reach; z += spacing)
    for (let x = -reach; x < reach; x += spacing) {
      const px = x + (rng() - 0.5) * spacing;
      const pz = z + (rng() - 0.5) * spacing;
      const [luck, size, kind, tint] = [rng(), rng(), rng(), rng()];
      const out = Math.max(Math.abs(px), Math.abs(pz)) - half;
      if (out < 6 || Math.hypot(px, pz) > reach) continue;
      // Dense woods with clear edges, a scatter of single trees in between.
      const wood = mask.fbm(px / 150 + 31, pz / 150 - 17, 3);
      if (luck > (wood > lerp(0.3, -0.05, density) ? 0.92 : 0.07)) continue;
      const y = gen.apronAt(px, pz);
      if (y < gen.waterAt(px, pz) + 1.2) continue;
      if (Math.abs(gen.apronAt(px + 4, pz) - y) + Math.abs(gen.apronAt(px, pz + 4) - y) > 5)
        continue;
      trees.push({
        x: px,
        z: pz,
        y: y - 0.35, // the land out here is drawn coarsely; roots hide the difference
        scale: lerp(styleDef.scale[0], styleDef.scale[1], size) * 1.1,
        kind: kind < styleDef.coniferBias ? 0 : 1,
        tint,
      });
    }
  return trees;
}
