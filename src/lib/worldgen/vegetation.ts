import { VEGETATION_STYLES } from '@/config/constants';
import { SimplexNoise } from '@/lib/noise';
import { mulberry32 } from '@/lib/rng';
import { lerp } from '@/lib/utils';
import type { GeneratedWorld, TreeInstance, WorldState } from '@/types/world';

type Sampler = (x: number, z: number) => number;

export function generateVegetation(
  world: WorldState,
  sampler: Sampler,
  waterAt: Sampler,
  size: number,
  isOccupied: (x: number, z: number) => boolean,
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

  // Trees somebody mapped stand exactly where they are.
  for (const [gx, gz] of analysis?.treePoints ?? []) {
    const x = (gx / analysis!.width - 0.5) * size;
    const z = (gz / analysis!.height - 0.5) * size;
    const y = sampler(x, z);
    if (y < waterAt(x, z) + 0.2) continue;
    trees.push({
      x,
      z,
      y,
      scale: lerp(styleDef.scale[0], styleDef.scale[1], rng()),
      kind: rng() < styleDef.coniferBias ? 0 : 1,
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
        if (cls === 2) m += 0.8;
        else if (cls === 3 || cls === 4 || cls === 1) continue;
        // Open ground in a real town is mostly yards, not woodland.
        else if (analysis.geo) m -= 0.3;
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
        kind: rng() < styleDef.coniferBias ? 0 : 1,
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
