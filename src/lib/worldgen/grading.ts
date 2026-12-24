import type { RoadPolyline } from '@/types/world';
import { makeSampler } from './heightfield';

/** Room beside the carriageway for a curb and sidewalk. */
export const SIDEWALK_WIDTH = 1.7;
export const CURB_WIDTH = 0.18;
/** How far a graded street blends back into the untouched ground. */
const SHOULDER = 7;

/**
 * Cuts every street into the terrain as one smooth profile, so pavement never
 * dips into the ground or floats above it. Streets that cross blend by
 * distance, which gives an intersection a single shared level.
 *
 * Deep-water spans are left alone: they become bridges, and raising the bed
 * would build a causeway under them. Returns how strongly each vertex belongs
 * to a street (0..1), so later steps can leave the roadway untouched.
 */
export function gradeRoads(
  heights: Float32Array,
  res: number,
  size: number,
  lines: RoadPolyline[],
  options: {
    waterAt: (x: number, z: number) => number;
    waterEnabled: boolean;
    sidewalks: boolean;
  },
): Float32Array {
  const half = size / 2;
  const cell = size / (res - 1);
  const step = Math.min(3, cell * 0.6);
  const cover = new Float32Array(heights.length);
  const window = Math.max(3, Math.round(12 / step));

  for (let pass = 0; pass < 2; pass++) {
    const sampler = makeSampler(heights, res, size);
    const sum = new Float32Array(heights.length);
    const weight = new Float32Array(heights.length);
    for (const line of lines) {
      if (line.deck || line.foot) continue;
      const points: [number, number][] = [];
      for (let i = 1; i < line.pts.length; i++) {
        const [ax, az] = line.pts[i - 1];
        const [bx, bz] = line.pts[i];
        const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
        for (let s = i === 1 ? 0 : 1; s <= steps; s++)
          points.push([ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps]);
      }
      if (points.length < 2) continue;

      let profile = points.map(([x, z]) => sampler(x, z));
      for (let round = 0; round < 2; round++) {
        const prefix = [0];
        for (const h of profile) prefix.push(prefix[prefix.length - 1] + h);
        profile = profile.map((_, i) => {
          const a = Math.max(0, i - window);
          const b = Math.min(profile.length, i + window + 1);
          return (prefix[b] - prefix[a]) / (b - a);
        });
      }

      const flat =
        line.width / 2 + (options.sidewalks ? CURB_WIDTH + SIDEWALK_WIDTH : 0) + cell * 0.45;
      const reach = flat + SHOULDER;
      for (let i = 0; i < points.length; i++) {
        const [cx, cz] = points[i];
        const level = options.waterEnabled ? options.waterAt(cx, cz) : -Infinity;
        if (profile[i] < level - 0.7) continue;
        const target = Math.max(profile[i], level + 0.4);
        const x0 = Math.max(0, Math.floor((cx - reach + half) / cell));
        const x1 = Math.min(res - 1, Math.ceil((cx + reach + half) / cell));
        const z0 = Math.max(0, Math.floor((cz - reach + half) / cell));
        const z1 = Math.min(res - 1, Math.ceil((cz + reach + half) / cell));
        for (let z = z0; z <= z1; z++) {
          for (let x = x0; x <= x1; x++) {
            const d = Math.hypot(-half + x * cell - cx, -half + z * cell - cz);
            if (d >= reach) continue;
            const t = d <= flat ? 1 : 1 - (d - flat) / SHOULDER;
            const falloff = t * t * (3 - 2 * t);
            const k = z * res + x;
            const w = falloff / (d * d + 1);
            sum[k] += w * target;
            weight[k] += w;
            if (falloff > cover[k]) cover[k] = falloff;
          }
        }
      }
    }
    for (let k = 0; k < heights.length; k++)
      if (weight[k] > 0) heights[k] += (sum[k] / weight[k] - heights[k]) * cover[k];
  }
  return cover;
}
