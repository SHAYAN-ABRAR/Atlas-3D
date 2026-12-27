/**
 * Reads drawn maps: street maps, plans and illustrations. They are made of a
 * few flat inks, so the question is what each ink stands for. Color settles
 * water and greenery. Of the rest, streets are the inks laid out as long, even
 * ribbons, the ground is the one closest to bare paper, and compact patches
 * that stand out from it are buildings. Outlines, letters and symbols stand
 * for nothing: they take on whatever lies around them.
 */

import { BUILDING, ROAD, TERRAIN, VEGETATION, WATER } from './classify';

export interface DrawnMap {
  /** What every pixel shows. */
  classes: Uint8Array;
  /** Which building a pixel belongs to, counted from 1; 0 where there is none. */
  plots: Int32Array;
  /** 1 where letters, symbols and outlines hide what is drawn. */
  blank: Uint8Array;
  /** 1 where the greenery is woodland, not lawn. */
  woods: Uint8Array;
}

/** Marks a pixel that is an edge, a letter or a symbol. */
const NONE = 255;
/** Values this close together are one ink with the marks of compression. */
const FLATNESS = 12;
/** Inks closer together than this are one ink with some noise. */
const SAME_INK = 9;
const MOST_INKS = 28;
/** Lines up to this wide are outlines, not things. */
const LINE = 3.2;

interface Color {
  r: number;
  g: number;
  b: number;
}

interface Ink extends Color {
  /** Part of the picture it covers. */
  share: number;
  /** Typical width of its patches, in pixels. */
  wide: number;
  /** How much of it lies in patches that reach across a good part of the picture. */
  spanning: number;
  /** High for long ribbons of one width, low for anything else. */
  ribbon: number;
}

const colorDistance = (a: Color, r: number, g: number, b: number) =>
  Math.hypot(a.r - r, a.g - g, a.b - b);

/** Reads a square RGBA picture, or returns null when it is a photograph. */
export function readDrawnMap(data: Uint8ClampedArray, side: number): DrawnMap | null {
  if (!isDrawn(data, side)) return null;
  const colors = findInks(data, side);
  const ink = assignInks(data, colors);
  const { depth, regions, regionOf } = findPatches(ink, side);
  const inks = colors.map((color, k) => measure(color, k, regions, depth, regionOf, side));
  const { meaning, wooded } = interpret(inks);

  const classes = new Uint8Array(ink.length).fill(NONE);
  const plots = new Int32Array(ink.length);
  const woods = new Uint8Array(ink.length);
  let count = 0;
  const plotOf = regions.map((region) => {
    const meant = meaning[region.ink];
    // White around letters and dots of a symbol look like a street's ink.
    if (meant === ROAD && region.span < side * 0.06) return -1;
    if (meant === WATER && region.area < side * side * 0.0002) return -1;
    return meant === BUILDING ? ++count : 0;
  });
  for (let i = 0; i < ink.length; i++) {
    const region = regionOf[i];
    if (region < 0 || plotOf[region] < 0 || meaning[ink[i]] === NONE) continue;
    classes[i] = meaning[ink[i]];
    plots[i] = plotOf[region];
    if (wooded[ink[i]]) woods[i] = 1;
  }
  const blank = Uint8Array.from(classes, (c) => (c === NONE ? 1 : 0));
  fillGaps(classes, plots, side);
  return { classes, plots, blank, woods };
}

const keyOf = (data: Uint8ClampedArray, i: number) =>
  ((data[i] >> 2) << 12) | ((data[i + 1] >> 2) << 6) | (data[i + 2] >> 2);
const red = (key: number) => ((key >> 12) << 2) + 2;
const green = (key: number) => (((key >> 6) & 63) << 2) + 2;
const blue = (key: number) => ((key & 63) << 2) + 2;

/** Whether the values in a square of pixels stay within `most` of each other. */
function isEven(data: Uint8ClampedArray, side: number, start: number, size: number, most: number) {
  for (let k = 0; k < 3; k++) {
    let low = 255;
    let high = 0;
    for (let z = 0; z < size; z++)
      for (let x = 0; x < size; x++) {
        const v = data[(start + z * side + x) * 4 + k];
        if (v < low) low = v;
        if (v > high) high = v;
      }
    if (high - low > most) return false;
  }
  return true;
}

/**
 * A drawing is even in many places, mostly in several colors. A photograph is
 * even on calm water at most.
 */
function isDrawn(data: Uint8ClampedArray, side: number): boolean {
  const colorAt = (i: number) => (data[i * 4] << 16) | (data[i * 4 + 1] << 8) | data[i * 4 + 2];
  const even: number[] = [];
  const uneven: number[] = [];
  const counts = new Map<number, number>();
  for (let z = 0; z + 4 <= side; z += 4)
    for (let x = 0; x + 4 <= side; x += 4) {
      const i = z * side + x;
      if (!isEven(data, side, i, 4, FLATNESS / 2)) {
        uneven.push(i);
        continue;
      }
      const key = colorAt(i);
      even.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  const all = (side / 4) ** 2;
  if (even.length < all * 0.2) return false;
  let top = even[0];
  counts.forEach((n, key) => {
    if (n > counts.get(top)!) top = key;
  });
  const off = (key: number) =>
    Math.max(...[16, 8, 0].map((by) => Math.abs(((key >> by) & 255) - ((top >> by) & 255))));
  const like = even.filter((key) => off(key) <= FLATNESS).length;
  if (even.length - like > (all - like) * 0.06) return true;
  // With a single color, it takes the paper that shows between the lines. A lake ends at its shore.
  const paper = uneven.filter((i) =>
    [0, 1, 2, 3].some((z) => [0, 1, 2, 3].some((x) => off(colorAt(i + z * side + x)) <= 2)),
  );
  return paper.length > uneven.length / 2;
}

/** The flat colors a picture is made of, most used first. */
function findInks(data: Uint8ClampedArray, side: number): Color[] {
  // Small squares see the inks of narrow streets too.
  const counts = new Uint32Array(1 << 18);
  for (let z = 0; z + 2 <= side; z += 2)
    for (let x = 0; x + 2 <= side; x += 2) {
      const i = z * side + x;
      if (!isEven(data, side, i, 2, FLATNESS)) continue;
      for (const j of [i, i + 1, i + side, i + side + 1]) counts[keyOf(data, j * 4)]++;
    }

  let used: (Color & { n: number })[] = [];
  counts.forEach((n, key) => {
    if (n) used.push({ r: red(key), g: green(key), b: blue(key), n });
  });
  const inks: Color[] = [];
  while (inks.length < MOST_INKS && used.length) {
    let center = used.reduce((a, b) => (b.n > a.n ? b : a));
    for (let round = 0; round < 2; round++) {
      const sum = { r: 0, g: 0, b: 0, n: 0 };
      for (const c of used) {
        if (colorDistance(center, c.r, c.g, c.b) > SAME_INK) continue;
        sum.r += c.r * c.n;
        sum.g += c.g * c.n;
        sum.b += c.b * c.n;
        sum.n += c.n;
      }
      if (!sum.n) break;
      center = { r: sum.r / sum.n, g: sum.g / sum.n, b: sum.b / sum.n, n: sum.n };
    }
    if (center.n < side * side * 0.0015) break;
    inks.push(center);
    used = used.filter((c) => colorDistance(center, c.r, c.g, c.b) > SAME_INK);
  }
  return inks;
}

/** The ink of every pixel, NONE for the blends along edges. */
function assignInks(data: Uint8ClampedArray, inks: Color[]) {
  const nearest = new Int16Array(1 << 18).fill(-1);
  const ink = new Uint8Array(data.length / 4);
  for (let i = 0; i < ink.length; i++) {
    const key = keyOf(data, i * 4);
    if (nearest[key] < 0) {
      let best = 15;
      nearest[key] = NONE;
      inks.forEach((c, k) => {
        const d = colorDistance(c, red(key), green(key), blue(key));
        if (d >= best) return;
        best = d;
        nearest[key] = k;
      });
    }
    ink[i] = nearest[key];
  }
  return ink;
}

/** Distance of every pixel to the edge of the patch it lies in. The picture's border is no edge. */
export function depthsOf(patch: ArrayLike<number>, side: number): Float32Array {
  const depth = new Float32Array(patch.length).fill(side);
  const pass = (i: number, x: number, z: number, by: 1 | -1) => {
    let d = depth[i];
    const look = (dx: number, dz: number, far: number) => {
      if (x + dx < 0 || x + dx >= side || z + dz < 0 || z + dz >= side) return;
      const j = i + dz * side + dx;
      if (patch[j] === patch[i]) d = Math.min(d, depth[j] + far);
      else if (far === 1) d = 0.5;
    };
    look(-by, 0, 1);
    look(0, -by, 1);
    look(-by, -by, Math.SQRT2);
    look(by, -by, Math.SQRT2);
    depth[i] = d;
  };
  for (let i = 0; i < patch.length; i++) pass(i, i % side, (i / side) | 0, 1);
  for (let i = patch.length - 1; i >= 0; i--) pass(i, i % side, (i / side) | 0, -1);
  return depth;
}

interface Patch {
  ink: number;
  area: number;
  /** Mean distance of its pixels to its edge. */
  depth: number;
  /** Longer side of the square it fits in. */
  span: number;
}

/** Connected patches of one ink. Specks and hairlines are taken out of `ink`. */
function findPatches(ink: Uint8Array, side: number) {
  const depth = depthsOf(ink, side);
  const regionOf = new Int32Array(ink.length).fill(-1);
  const regions: Patch[] = [];
  const queue = new Int32Array(ink.length);
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] === NONE || regionOf[start] >= 0) continue;
    const id = regions.length;
    let tail = 0;
    queue[tail++] = start;
    regionOf[start] = id;
    let sum = 0;
    let deepest = 0;
    let [x0, x1, z0, z1] = [side, 0, side, 0];
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      const x = i % side;
      const z = (i / side) | 0;
      sum += depth[i];
      deepest = Math.max(deepest, depth[i]);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
      const visit = (j: number) => {
        if (regionOf[j] >= 0 || ink[j] !== ink[start]) return;
        regionOf[j] = id;
        queue[tail++] = j;
      };
      if (x > 0) visit(i - 1);
      if (x < side - 1) visit(i + 1);
      if (z > 0) visit(i - side);
      if (z < side - 1) visit(i + side);
    }
    if (tail < 24 || deepest < 1.5) {
      for (let k = 0; k < tail; k++) {
        ink[queue[k]] = NONE;
        regionOf[queue[k]] = -1;
      }
      continue;
    }
    regions.push({
      ink: ink[start],
      area: tail,
      depth: sum / tail,
      span: Math.max(x1 - x0, z1 - z0) + 1,
    });
  }
  return { depth, regions, regionOf };
}

function measure(
  color: Color,
  k: number,
  regions: Patch[],
  depth: Float32Array,
  regionOf: Int32Array,
  side: number,
): Ink {
  let area = 0;
  let far = 0;
  let deep = 0;
  let longest = 0;
  for (const region of regions) {
    if (region.ink !== k) continue;
    area += region.area;
    deep += region.depth * region.area;
    if (region.span > side * 0.12) far += region.area;
    // The pixels of a ribbon lie a quarter of its width from its edge on average.
    longest = Math.max(longest, region.area / (4 * region.depth) ** 2);
  }
  if (!area) return { ...color, share: 0, wide: 0, spanning: 0, ribbon: 0 };
  const mean = deep / area;
  // How much deeper than average the deepest places are: 2 for an even ribbon.
  const histogram = new Uint32Array(400);
  for (let i = 0; i < depth.length; i++)
    if (regionOf[i] >= 0 && regions[regionOf[i]].ink === k)
      histogram[Math.min(399, Math.floor((depth[i] / mean) * 20))]++;
  let left = area * 0.02;
  let bin = 399;
  while (bin > 0 && left > histogram[bin]) left -= histogram[bin--];
  const uneven = Math.max(0.4, (bin + 0.5) / 20 - 1.5);
  return {
    ...color,
    share: area / (side * side),
    wide: 4 * mean,
    spanning: far / area,
    ribbon: longest / uneven ** 2,
  };
}

const light = ({ r, g, b }: Ink) => 0.299 * r + 0.587 * g + 0.114 * b;
const vivid = ({ r, g, b }: Ink) => Math.max(r, g, b) - Math.min(r, g, b);

/** What each ink stands for, and which greens are woods. */
function interpret(inks: Ink[]): { meaning: number[]; wooded: boolean[] } {
  let sum = 0;
  let covered = 0;
  for (const ink of inks) {
    sum += light(ink) * ink.share;
    covered += ink.share;
  }
  const dark = sum / covered < 100;
  // Outlines come in short pieces, narrow streets run on.
  const meaning: number[] = inks.map((ink) =>
    ink.wide < LINE && ink.spanning < 0.3 ? NONE : TERRAIN,
  );
  const open = (k: number) => meaning[k] === TERRAIN;

  // Everything on a dark map is bluish, so water is the bluest ink and what comes close to it.
  const bluish = inks.map(({ r, g, b }) => (b >= g + 3 ? (b - r) / Math.max(b, 50) : 0));
  const bluest = inks.reduce(
    (most, ink, k) =>
      open(k) && ink.share > 0.004 && ink.wide > 8 ? Math.max(most, bluish[k]) : most,
    0,
  );
  inks.forEach((ink, k) => {
    if (!open(k)) return;
    if (bluest > (dark ? 0.5 : 0.21) && bluish[k] > bluest * 0.75) meaning[k] = WATER;
    else if (ink.g >= ink.r + 5 && ink.g >= ink.b - 1 && ink.g - Math.min(ink.r, ink.b) >= 12)
      meaning[k] = VEGETATION;
  });

  inks.forEach((ink, k) => {
    if (!open(k) || ink.wide > 26 || ink.share > 0.2) return;
    const usual = Math.min(ink.r, ink.g, ink.b) > 248 || (vivid(ink) > 40 && ink.r > ink.b);
    if (ink.spanning > 0.5 ? ink.ribbon > (usual ? 15 : 35) : ink.spanning > 0.2 && ink.ribbon > 50)
      meaning[k] = ROAD;
  });

  // Bare ground is the lightest ink of a light map and the darkest of a dark one.
  const rest = inks.filter((_, k) => open(k));
  const largest = rest.reduce((most, ink) => Math.max(most, ink.share), 0);
  const shade = (ink: Ink) => (dark ? light(ink) : 255 - light(ink));
  const ground = rest
    .filter((ink) => ink.share > Math.max(0.02, largest * 0.15))
    .reduce((least, ink) => Math.min(least, shade(ink)), Infinity);
  inks.forEach((ink, k) => {
    if (open(k) && shade(ink) > ground + 5 && ink.wide < 60) meaning[k] = BUILDING;
  });
  // Maps draw lawns pale and woods dark; the bluish greens are sports grounds.
  const wooded = inks.map(
    (ink, k) => !dark && meaning[k] === VEGETATION && shade(ink) > ground + 35 && ink.r > ink.b - 5,
  );
  return { meaning, wooded };
}

/** Pixels that stand for nothing take on the nearest thing around them. */
function fillGaps(classes: Uint8Array, plots: Int32Array, side: number) {
  const queue = new Int32Array(classes.length);
  let tail = 0;
  for (let i = 0; i < classes.length; i++) if (classes[i] !== NONE) queue[tail++] = i;
  if (!tail) {
    classes.fill(TERRAIN);
    return;
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % side;
    const visit = (j: number) => {
      if (classes[j] !== NONE) return;
      classes[j] = classes[i];
      plots[j] = plots[i];
      queue[tail++] = j;
    };
    if (x > 0) visit(i - 1);
    if (x < side - 1) visit(i + 1);
    if (i >= side) visit(i - side);
    if (i < classes.length - side) visit(i + side);
  }
}
