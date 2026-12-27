import { SAND, VEGETATION } from '@/lib/classify';
import { SimplexNoise } from '@/lib/noise';
import { clamp } from '@/lib/utils';
import type { Point } from '@/lib/polygon';
import type { MapAnalysis, Quay, RoadPolyline } from '@/types/world';
import type { Grid } from './cuts';
import { streetEdge } from './grading';
import { along } from './near';
import { PROMENADE } from './quays';

/** How far around a spot counts towards how built-up it is, in metres, and how large a quarter is. */
const AROUND = 32;
const QUARTER = 120;
/** Share of the land under roofs where lawns start to give way, and where none are left. */
const [OPEN, DENSE] = [0.24, 0.4];
/** In a quarter this dense, nobody leaves a strip of grass beside a street. */
const [SUBURB, TOWN] = [0.12, 0.2];
const VERGE = 3.5;

const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * How much of the ground is paved or bare, 0..1 at every sample. Where a town
 * stands wall to wall, what lies between its houses is yards and lanes, not
 * lawn, unless the map has something green or a beach there. `covered` marks samples
 * under a roof, `water` those under water, which count for neither side.
 */
export function pavedGround(
  { res, size }: Grid,
  { covered, water }: Record<'covered' | 'water', Uint8Array>,
  { streets, quays }: { streets: RoadPolyline[]; quays: Quay[] },
  map: MapAnalysis,
  seed: number,
): Float32Array {
  const cell = size / (res - 1);
  const verge = new Uint8Array(covered.length);
  const mark = (pts: Point[], radius: number) => {
    const on = (v: number) => clamp(Math.round((v + size / 2) / cell), 0, res - 1);
    for (const { x, z } of along(pts, cell))
      for (let gz = on(z - radius); gz <= on(z + radius); gz++)
        for (let gx = on(x - radius); gx <= on(x + radius); gx++)
          if (Math.hypot(gx * cell - size / 2 - x, gz * cell - size / 2 - z) < radius)
            verge[gz * res + gx] = 1;
  };
  for (const street of streets) if (!street.foot) mark(street.pts, streetEdge(street) + VERGE);
  for (const { pts } of quays)
    mark(
      pts.map(({ x, z }) => [x, z]),
      PROMENADE + VERGE,
    );
  /** The mean around each sample: two passes of a box in each direction. */
  const around = (values: Float32Array, metres: number) => {
    const reach = Math.max(1, Math.round(metres / 2 / cell));
    for (let pass = 0; pass < 4; pass++) {
      const [step, line] = pass % 2 ? [res, 1] : [1, res];
      const next = new Float32Array(values.length);
      for (let l = 0; l < res; l++) {
        const at = (i: number) => values[l * line + i * step];
        let sum = 0;
        for (let i = 0; i < reach; i++) sum += at(i);
        for (let i = 0; i < res; i++) {
          if (i + reach < res) sum += at(i + reach);
          if (i - reach > 0) sum -= at(i - reach - 1);
          next[l * line + i * step] =
            sum / (Math.min(res - 1, i + reach) - Math.max(0, i - reach) + 1);
        }
      }
      values = next;
    }
    return values;
  };
  const dry = Float32Array.from(water, (wet) => (wet ? 0 : 1));
  const [roofs, quarter] = [AROUND, QUARTER].map((metres) => {
    const land = around(dry, metres);
    return around(Float32Array.from(covered), metres).map(
      (roof, i) => roof / Math.max(0.2, land[i]),
    );
  });

  const patches = new SimplexNoise(seed ^ 0x1b873593);
  const open = (x: number, z: number) => {
    const gx = clamp(Math.round((x / size + 0.5) * map.width - 0.5), 0, map.width - 1);
    const gz = clamp(Math.round((z / size + 0.5) * map.height - 0.5), 0, map.height - 1);
    const cell = map.cells[gz * map.width + gx];
    return cell === VEGETATION || cell === SAND;
  };
  return roofs.map((share, i) => {
    const x = (i % res) * cell - size / 2;
    const z = Math.floor(i / res) * cell - size / 2;
    if (open(x, z)) return 0;
    return Math.max(
      smooth(OPEN, DENSE, share + 0.07 * patches.noise2D(x / 13, z / 13)),
      verge[i] ? smooth(SUBURB, TOWN, quarter[i]) : 0,
    );
  });
}
