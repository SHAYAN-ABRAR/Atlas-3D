/**
 * Reads an aerial photograph. No color means one thing there: a sunlit street
 * and a roof are the same gray, and a pond is as dark green as a tree. What
 * holds in every photo is that a street stays even along its own length, water
 * is dark and calm, plants are greener than the rest, and roofs are rough.
 */

import { BUILDING, ROAD, TERRAIN, VEGETATION, WATER } from './classify';
import { depthsOf } from './map-inks';
import { traceStreets, type Street } from './map-streets';
import type { Point } from './polygon';
import { mulberry32 } from './rng';
import { clamp } from './utils';
import { along, lengthOf } from './worldgen/near';

/** One value per pixel of the photo at half its size, which takes the noise out. */
type Plane = Float32Array;

interface Photo {
  side: number;
  r: Plane;
  g: Plane;
  b: Plane;
  light: Plane;
}

export interface PhotoReading {
  classes: Uint8Array;
  streets: Street[];
  /** 1 where trees stand, as opposed to lawns. */
  woods: Uint8Array;
  /** Outlines of buildings where the photo shows roofs. */
  lots: Point[][];
}

/** `data` holds the RGBA pixels of a square picture; everything comes back in those pixels. */
export function readPhoto(data: Uint8ClampedArray, whole: number): PhotoReading {
  const photo = withoutCast(data, whole);
  const { side, r, g, b, light } = photo;
  const fine = roughness(light, side, 1);
  const coarse = roughness(light, side, 5);
  const water = findWater(photo, fine);
  const greener = blur(
    light.map((l, i) => (g[i] - (r[i] + b[i]) / 2) / (l + 20)),
    side,
    1,
  );
  // Roofs catch the light; the yards between them lie in the shade.
  const around = blur(light, side, 12);
  const near = blur(light, side, 1);
  const isRoof = (i: number) => coarse[i] > ROUGH && near[i] > around[i] - SHADE;
  let classes: Uint8Array = Uint8Array.from(light, (_, i) =>
    water[i] ? WATER : greener[i] > GREEN ? VEGETATION : isRoof(i) ? BUILDING : TERRAIN,
  );
  for (let round = 0; round < 3; round++) classes = evenOut(classes, side);

  const lines = traceStreets(findLines(photo, water), new Uint8Array(light.length), side).map(
    ({ pts }) => ({ pts, width: widthOf(pts, photo) }),
  );
  const streets = lines.filter((line) => isStreet(line, lines, classes, side));
  const onStreet = drawn(streets, side);
  for (let i = 0; i < classes.length; i++)
    if (onStreet[i] && classes[i] !== WATER) classes[i] = ROAD;

  const lots = layLots(classes, streets, side);
  // Rocks and clearings look like roofs. A few of those along no street are no town.
  if (!lots.length && classes.filter((c) => c === BUILDING).length < classes.length * TOWN)
    classes = classes.map((c) => (c === BUILDING ? TERRAIN : c));
  const scale = whole / side;
  const at = (i: number) =>
    Math.floor(Math.floor(i / whole) / scale) * side + Math.floor((i % whole) / scale);
  return {
    classes: Uint8Array.from({ length: whole * whole }, (_, i) => classes[at(i)]),
    streets: streets.map(({ pts, width }) => ({
      pts: pts.map(([x, z]) => [x * scale, z * scale]),
      width: width * scale,
    })),
    woods: Uint8Array.from({ length: whole * whole }, (_, i) => {
      const j = at(i);
      return classes[j] === VEGETATION && (fine[j] > 8 || light[j] < 75) ? 1 : 0;
    }),
    lots: lots.map((ring) => ring.map(([x, z]) => [x * scale, z * scale])),
  };
}

/** Plants are greener than their brightness by this share. */
const GREEN = 0.11;
/** Brightness varies by this much around roofs, and yards are darker than the town around them by that much. */
const [ROUGH, SHADE] = [17, 12];

/** Haze and cameras do not make a photo greener than this. More than that is a forest. */
const GREENEST_CAST = 0.08;

/** The photo at half its size. Haze and camera tint everything alike, so what is brightest is taken for gray. */
function withoutCast(data: Uint8ClampedArray, whole: number): Photo {
  const side = whole >> 1;
  const [r, g, b] = [0, 1, 2].map((k) =>
    Float32Array.from({ length: side * side }, (_, i) => {
      const j = (((i / side) | 0) * whole + (i % side)) * 8 + k;
      return (data[j] + data[j + 4] + data[j + whole * 4] + data[j + whole * 4 + 4]) / 4;
    }),
  );
  const lightOf = () => r.map((v, i) => 0.3 * v + 0.59 * g[i] + 0.11 * b[i]);
  const light = lightOf();
  const bright = light.slice().sort()[Math.floor(light.length * 0.65)];
  const cast = [r, g, b].map((plane) => {
    const shares = plane
      .map((v, i) => (light[i] > bright && light[i] < 250 ? v / light[i] : -1))
      .filter((v) => v >= 0)
      .sort();
    return shares[shares.length >> 1] || 1;
  });
  const strength = clamp(GREENEST_CAST / (cast[1] - (cast[0] + cast[2]) / 2), 0, 1) || 1;
  [r, g, b].forEach((plane, k) => {
    for (let i = 0; i < plane.length; i++) plane[i] /= 1 + (cast[k] - 1) * strength;
  });
  return { side, r, g, b, light: lightOf() };
}

/** The mean over a square around each pixel. */
function blur(values: Plane, side: number, radius: number): Plane {
  let from = values;
  for (const [step, line] of [
    [1, side],
    [side, 1],
  ]) {
    const next = new Float32Array(values.length);
    for (let l = 0; l < side; l++) {
      let sum = 0;
      for (let i = 0; i < radius; i++) sum += from[l * line + i * step];
      for (let i = 0; i < side; i++) {
        if (i + radius < side) sum += from[l * line + (i + radius) * step];
        if (i > radius) sum -= from[l * line + (i - radius - 1) * step];
        next[l * line + i * step] =
          sum / (Math.min(side - 1, i + radius) - Math.max(0, i - radius) + 1);
      }
    }
    from = next;
  }
  return from;
}

/** How much brightness varies around each pixel. */
function roughness(light: Plane, side: number, radius: number): Plane {
  const mean = blur(light, side, radius);
  const squares = blur(
    light.map((l) => l * l),
    side,
    radius,
  );
  return squares.map((s, i) => Math.sqrt(Math.max(0, s - mean[i] * mean[i])));
}

/** Calm dark patches, too wide and too large to be a shadow. */
function findWater({ side, r, b, light }: Photo, fine: Plane): Uint8Array {
  const calm = blur(fine, side, 1);
  const mask = Uint8Array.from(light, (l, i) =>
    calm[i] < 4 && l < 75 && r[i] - b[i] < 0.1 * (l + 20) ? 1 : 0,
  );
  const depth = depthsOf(mask, side);
  const water = new Uint8Array(mask.length);
  const seen = new Uint8Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const patch = [start];
    seen[start] = 1;
    let deepest = 0;
    let sum = 0;
    for (let head = 0; head < patch.length; head++) {
      const i = patch[head];
      deepest = Math.max(deepest, depth[i]);
      sum += light[i];
      for (const j of beside(i, side))
        if (mask[j] && !seen[j]) {
          seen[j] = 1;
          patch.push(j);
        }
    }
    if (deepest < 3 || patch.length < side * side * 0.0015) continue;
    // Along the bank the calm ends a few pixels before the water does.
    const mean = sum / patch.length;
    for (const i of patch) water[i] = 1;
    let edge = patch;
    for (let step = 0; step < 3; step++) {
      const next: number[] = [];
      for (const i of edge)
        for (const j of beside(i, side))
          if (!water[j] && Math.abs(light[j] - mean) < 14) {
            water[j] = 1;
            next.push(j);
          }
      edge = next;
    }
  }
  return water;
}

function beside(i: number, side: number): number[] {
  const x = i % side;
  const out: number[] = [];
  if (x > 0) out.push(i - 1);
  if (x < side - 1) out.push(i + 1);
  if (i >= side) out.push(i - side);
  if (i < side * (side - 1)) out.push(i + side);
  return out;
}

/** Every pixel takes the class most common around it, which rounds off ragged edges and drops specks. */
function evenOut(classes: Uint8Array, side: number): Uint8Array {
  const shares = [TERRAIN, WATER, VEGETATION, ROAD, BUILDING].map((c) =>
    blur(
      Float32Array.from(classes, (v) => (v === c ? 1 : 0)),
      side,
      2,
    ),
  );
  return classes.map((c, i) =>
    shares.reduce((best, share, k) => (share[i] > shares[best][i] + 1e-6 ? k : best), c),
  );
}

/** Directions a line may take, and how far along it a pixel looks for company. */
const WAYS = 24;
const REACH = 30;
/** Closest that two streets run next to each other, in pixels. */
const APART = 7;
/** Contrasts much smaller than this are furrows in a field. */
const FAINT = 20;
/** Streets take up about this much of a photo; the surest of them hold on to the less sure ones. */
const [SURE, LIKELY] = [0.018, 0.04];
/** How sure those have to be at least: a photo need not show any street. */
const [SUREST, FAINTEST] = [0.17, 0.11];

/** Marks lines along which the photo stays even while it changes across them. */
function findLines({ side, r, g, b, light }: Photo, water: Uint8Array): Uint8Array {
  const count = side * side;
  const [l, warm, cold] = [light, r.map((v, i) => v - g[i]), b.map((v, i) => v - g[i])].map((v) =>
    blur(v, side, 1),
  );
  /** Steps along a line in each direction: x and z in turn, as this is read millions of times. */
  const linesOf = (reach: number, step: number) =>
    Array.from({ length: WAYS }, (_, way) => {
      const angle = (way / WAYS) * Math.PI;
      const out: number[] = [];
      for (let s = -reach; s <= reach; s += step)
        out.push(Math.round(s * Math.cos(angle)), Math.round(s * Math.sin(angle)));
      return Int16Array.from(out);
    });

  /** How much a line differs from the pixel `i`, which it passes `across` pixels away. */
  const short = linesOf(15, 3);
  const change = (i: number, way: number, across: number) => {
    const line = short[way];
    const angle = (way / WAYS + 0.5) * Math.PI;
    const x = (i % side) + (across && Math.round(across * Math.cos(angle)));
    const z = ((i / side) | 0) + (across && Math.round(across * Math.sin(angle)));
    let sum = 0;
    let n = 0;
    for (let k = 0; k < line.length; k += 2) {
      const u = x + line[k];
      const v = z + line[k + 1];
      if (u < 0 || v < 0 || u >= side || v >= side) continue;
      const j = v * side + u;
      sum +=
        Math.min(60, Math.abs(l[j] - l[i])) +
        Math.abs(warm[j] - warm[i]) +
        Math.abs(cold[j] - cold[i]);
      n++;
    }
    return n ? sum / n : 0;
  };
  const ways = new Uint8Array(count);
  let evidence = new Float32Array(count);
  // The middle of a street never lies at the very edge of water. The shore itself does.
  const shore = blur(Float32Array.from(water), side, 2);
  for (let i = 0; i < count; i++) {
    if (shore[i] > 0) continue;
    let least = Infinity;
    let mean = 0;
    for (let way = 0; way < WAYS; way++) {
      const along = change(i, way, 0);
      mean += along / WAYS;
      if (along < least) {
        least = along;
        ways[i] = way;
      }
    }
    // A street stands out from what lies on either side of it. The edge of a field does not.
    const [left, right] = [-1, 1].map((k) =>
      Math.max(change(i, ways[i], k * 5), change(i, ways[i], k * 8)),
    );
    const contrast = Math.min(mean, left, right);
    evidence[i] = Math.max(0, contrast - least) / (contrast + FAINT);
  }

  // Pixels in line with others that run the same way back each other up.
  const long = linesOf(REACH, 2);
  for (let round = 0; round < 2; round++) {
    const from = evidence;
    evidence = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const x = i % side;
      const z = (i / side) | 0;
      const line = long[ways[i]];
      let sum = 0;
      let n = 0;
      for (let k = 0; k < line.length; k += 2) {
        const u = x + line[k];
        const v = z + line[k + 1];
        if (u < 0 || v < 0 || u >= side || v >= side) continue;
        n++;
        const j = v * side + u;
        const turn = Math.abs(ways[j] - ways[i]);
        if (Math.min(turn, WAYS - turn) <= 2) sum += from[j];
      }
      if (n > 12 && !water[i]) evidence[i] = sum / n;
    }
  }

  // The middle of a line has the most evidence across it.
  const crest: number[] = [];
  for (let z = 2; z < side - 2; z++)
    for (let x = 2; x < side - 2; x++) {
      const i = z * side + x;
      if (evidence[i] < FAINTEST) continue;
      const across = (ways[i] / WAYS + 0.5) * Math.PI;
      let highest = true;
      for (let k = -APART; k <= APART; k++) {
        const u = clamp(x + Math.round(k * Math.cos(across)), 0, side - 1);
        const v = clamp(z + Math.round(k * Math.sin(across)), 0, side - 1);
        if (evidence[v * side + u] > evidence[i]) highest = false;
      }
      if (highest) crest.push(i);
    }
  crest.sort((p, q) => evidence[q] - evidence[p]);
  const likely = new Uint8Array(count);
  for (const i of crest.slice(0, count * LIKELY))
    for (const j of [i, i - 1, i + 1, i - side, i + side]) likely[j] = 1;
  const road = new Uint8Array(count);
  const kept = crest.slice(0, count * SURE).filter((i) => evidence[i] > SUREST);
  while (kept.length) {
    const i = kept.pop()!;
    if (road[i]) continue;
    road[i] = 1;
    for (const j of beside(i, side)) if (likely[j] && !road[j]) kept.push(j);
  }
  return road;
}

/** Shares of a photo: roofs that make a town by themselves, and the length of a line that has to be a street. */
const [TOWN, LONG_WAY] = [0.1, 0.25];

/**
 * Streets are long, lead on to others or out of the photo, or have roofs beside
 * them. Other lines are furrows, banks and edges of clearings.
 */
function isStreet(
  { pts, width }: Street,
  lines: Street[],
  classes: Uint8Array,
  side: number,
): boolean {
  if (lengthOf(pts) > side * LONG_WAY) return true;
  const endsOf = (line: Point[]) => [line[0], line[line.length - 1]];
  const others = lines.flatMap((line) => (line.pts === pts ? [] : endsOf(line.pts)));
  const leadsOn = endsOf(pts).some(
    ([x, z]) =>
      Math.min(x, z, side - x, side - z) < 2 ||
      others.some(([u, v]) => Math.hypot(u - x, v - z) < 1),
  );
  if (leadsOn) return true;
  // Houses stand right at the sidewalk or behind a front yard.
  const [near, far] = [0.5, 1.5].map((k) => width / 2 + WALK + k * NARROW);
  const beside = along(pts, 3).flatMap(({ x, z, dx, dz }) =>
    [-far, -near, near, far].map((by) => {
      const [u, v] = [x - dz * by, z + dx * by].map((p) => clamp(Math.floor(p), 0, side - 1));
      return classes[v * side + u];
    }),
  );
  return beside.filter((c) => c === BUILDING).length > beside.length / 4;
}

/** How far a street reaches to both sides before the photo changes, or the usual width where it does not. */
function widthOf(pts: Street['pts'], { side, light }: Photo): number {
  const widths: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const [[ax, az], [bx, bz]] = [pts[i - 1], pts[i]];
    const length = Math.hypot(bx - ax, bz - az);
    for (let s = 2; s < length; s += 4) {
      const [x, z] = [ax + ((bx - ax) * s) / length, az + ((bz - az) * s) / length];
      const at = (across: number) =>
        light[
          clamp(Math.floor(z + ((bx - ax) * across) / length), 0, side - 1) * side +
            clamp(Math.floor(x - ((bz - az) * across) / length), 0, side - 1)
        ];
      const [left, right] = [-1, 1].map((way) => {
        let k = 1;
        while (k <= 7 && Math.abs(at(k * way) - at(0)) < 22) k++;
        return k;
      });
      widths.push(left > 7 || right > 7 ? USUAL : left + right - 1);
    }
  }
  return widths.sort((a, b) => a - b)[widths.length >> 1] ?? USUAL;
}

/** Smallest and largest front of a building, room for a sidewalk before it, and for a yard behind it, in pixels. */
const [NARROW, BROAD, WALK, YARD] = [7, 13, 3, 3];
/** Rows of buildings laid out behind each other on either side of a street. */
const ROWS = 5;

/**
 * Where one roof ends and the next begins is lost in a photo. So roofs become
 * rows of buildings that face the street in front of them.
 */
function layLots(classes: Uint8Array, streets: Street[], side: number): Point[][] {
  const rng = mulberry32(0x9e3779b9);
  const taken = Uint8Array.from(classes, (c) => (c === ROAD || c === WATER ? 1 : 0));
  const lots: Point[][] = [];
  /** Builds on a rectangle that starts at (x, z), `front` along (dx, dz) and `deep` away from the street. */
  const build = (
    x: number,
    z: number,
    [dx, dz]: Point,
    away: number,
    front: number,
    deep: number,
  ) => {
    const at = (u: number, v: number): Point => [
      x + dx * u - dz * v * away,
      z + dz * u + dx * v * away,
    ];
    const inside: number[] = [];
    let roofs = 0;
    for (let v = 0.5; v < deep; v++)
      for (let u = 0.5; u < front; u++) {
        const [px, pz] = at(u, v).map(Math.floor);
        if (px < 0 || pz < 0 || px >= side || pz >= side) return false;
        const i = pz * side + px;
        if (taken[i]) return false;
        if (classes[i] === BUILDING) roofs++;
        inside.push(i);
      }
    if (roofs < inside.length * 0.6) return false;
    for (const i of inside) taken[i] = 1;
    lots.push([at(0, 0), at(front, 0), at(front, deep), at(0, deep)]);
    return true;
  };
  for (let row = 0; row < ROWS; row++)
    for (const { pts, width } of streets)
      for (const away of [-1, 1])
        for (let i = 1; i < pts.length; i++) {
          const [[ax, az], [bx, bz]] = [pts[i - 1], pts[i]];
          const length = Math.hypot(bx - ax, bz - az);
          const way: Point = [(bx - ax) / length, (bz - az) / length];
          for (let s = 0; s < length;) {
            const front = NARROW + rng() * (BROAD - NARROW);
            const off = width / 2 + WALK + row * (BROAD + YARD);
            const [x, z] = [
              ax + way[0] * s - way[1] * off * away,
              az + way[1] * s + way[0] * off * away,
            ];
            // A house that finds no room at its full depth may still fit with less.
            const fits = [BROAD, NARROW].some((deep) => build(x, z, way, away, front, deep));
            s += fits ? front + (rng() < 0.3 ? 1.5 : 0.2) : 2;
          }
        }
  return lots;
}

/** Width of a side street in pixels. */
const USUAL = 4;

/** Marks every pixel that streets cover. */
function drawn(streets: Street[], side: number): Uint8Array {
  const mask = new Uint8Array(side * side);
  for (const { pts, width } of streets)
    for (let i = 1; i < pts.length; i++) {
      const [[ax, az], [bx, bz]] = [pts[i - 1], pts[i]];
      const steps = Math.ceil(Math.hypot(bx - ax, bz - az)) || 1;
      for (let s = 0; s <= steps; s++) {
        const [x, z] = [ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps];
        for (let v = Math.max(0, Math.ceil(z - width / 2)); v < Math.min(side, z + width / 2); v++)
          for (
            let u = Math.max(0, Math.ceil(x - width / 2));
            u < Math.min(side, x + width / 2);
            u++
          )
            if (Math.hypot(u - x, v - z) <= width / 2) mask[v * side + u] = 1;
      }
    }
  return mask;
}
