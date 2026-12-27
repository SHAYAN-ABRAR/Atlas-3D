import * as THREE from 'three';
import { mulberry32, type Rng } from '@/lib/rng';
import type { FacadeKind } from '@/types/world';

/**
 * All surface detail in Atlas 3D is painted procedurally onto canvases —
 * no downloaded assets, deterministic per seed. Every surface is a full PBR
 * set: color, relief (normal), and occlusion-roughness-metalness in one map.
 * Glass and metal run from 0.08 to 0.18 rough and 0.85 metallic; masonry,
 * concrete and dry pavement from 0.70 to 0.95 rough and not metallic at all.
 */

export interface PbrTextures {
  map: THREE.Texture;
  /** On facades alpha is `MARK` where a part keeps its own color: frames, sills, signs. */
  normal: THREE.Texture;
  /** Red occlusion, green roughness, blue metalness. On facades alpha is `MARK` in window panes. */
  orm: THREE.Texture;
  /** Lit windows, for exported models only: on screen a shader furnishes the rooms. */
  emissive?: THREE.Texture;
}

export const disposeTextures = (set: PbrTextures) =>
  [set.map, set.normal, set.orm, set.emissive].forEach((t) => t?.dispose());

function tiling<T extends THREE.Texture>(texture: T, color = false): T {
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Finished pixels as a tiling texture. Unlike canvases these may use alpha freely. */
function mipped(data: Uint8Array<ArrayBuffer>, w: number, h: number): THREE.DataTexture {
  const texture = tiling(new THREE.DataTexture(data, w, h, THREE.RGBAFormat));
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** What one painted shape is made of. Heights and the rest run 0..1. */
interface Stuff {
  color?: string;
  height?: number;
  ao?: number;
  rough?: number;
  metal?: number;
  glow?: string;
  /** Window glass with a room behind it. */
  pane?: boolean;
  /** Keeps its own color, whatever the building is painted. */
  own?: boolean;
}

/** Alpha of whatever a map marks; 1 elsewhere. Not near zero, or image editors drop the other channels. */
export const MARK = 0.6;

/** Blurs a seamless field with a box `r` pixels to each side, twice over for a soft falloff. */
export function soften(field: Float32Array, w: number, h: number, r: number): Float32Array {
  const share = 1 / (2 * r + 1);
  const across = (from: Float32Array) => {
    const to = new Float32Array(from.length);
    for (let row = 0; row < from.length; row += w) {
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[row + ((i + w) % w)];
      for (let x = 0; x < w; x++) {
        to[row + x] = sum * share;
        sum += from[row + ((x + r + 1) % w)] - from[row + ((x - r + w) % w)];
      }
    }
    return to;
  };
  // A sum per column, and row after row: going down each column by itself takes far longer.
  const down = (from: Float32Array) => {
    const to = new Float32Array(from.length);
    const sums = new Float64Array(w);
    for (let i = -r; i <= r; i++)
      for (let x = 0, at = ((i + h) % h) * w; x < w; x++) sums[x] += from[at + x];
    for (let y = 0; y < h; y++) {
      const [row, next, last] = [y * w, ((y + r + 1) % h) * w, ((y - r + h) % h) * w];
      for (let x = 0; x < w; x++) {
        to[row + x] = sums[x] * share;
        sums[x] += from[next + x] - from[last + x];
      }
    }
    return to;
  };
  return down(across(down(across(field))));
}

/** Adds soft seamless noise to a field, `cells` bumps wide and up to `gain` high. */
function addNoise(
  field: Float32Array,
  w: number,
  h: number,
  cells: number,
  gain: number,
  rng: Rng,
) {
  const rows = Math.max(1, Math.round((cells * h) / w));
  const lattice = Float32Array.from({ length: cells * rows }, () => rng() * 2 - 1);
  const ease = (t: number) => t * t * (3 - 2 * t);
  const blend = Float64Array.from({ length: w }, (_, x) => ease(((x / w) * cells) % 1));
  const before = Uint16Array.from({ length: w }, (_, x) => (x / w) * cells);
  const after = before.map((i) => (i + 1) % cells);
  for (let y = 0; y < h; y++) {
    const v = (y / h) * rows;
    const j = Math.floor(v);
    const fy = ease(v - j);
    const [r0, r1] = [j * cells, ((j + 1) % rows) * cells];
    for (let x = 0; x < w; x++) {
      const a = before[x];
      const b = after[x];
      const top = lattice[r0 + a] + (lattice[r0 + b] - lattice[r0 + a]) * blend[x];
      const low = lattice[r1 + a] + (lattice[r1 + b] - lattice[r1 + a]) * blend[x];
      field[y * w + x] += (top + (low - top) * fy) * gain;
    }
  }
}

/** Paints color, relief, material and light layers together, so they always line up. */
class Painter {
  private color: CanvasRenderingContext2D;
  private relief: CanvasRenderingContext2D;
  private stuff: CanvasRenderingContext2D;
  private light: CanvasRenderingContext2D | null;
  /** Panes in red, parts with a color of their own in green. */
  private marks: CanvasRenderingContext2D | null;
  readonly rng: Rng;

  constructor(
    readonly w: number,
    readonly h: number,
    seed: number,
    base: Required<Omit<Stuff, 'glow' | 'pane' | 'own'>>,
    facade = false,
  ) {
    const layer = () => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      return canvas.getContext('2d', { willReadFrequently: true })!;
    };
    this.rng = mulberry32(seed);
    this.color = layer();
    this.relief = layer();
    this.stuff = layer();
    this.light = facade ? layer() : null;
    this.marks = facade ? layer() : null;
    if (this.light) {
      this.light.fillStyle = '#000';
      this.light.fillRect(0, 0, w, h);
    }
    this.rect(0, 0, w, h, base);
  }

  private layers(stuff: Stuff, draw: (ctx: CanvasRenderingContext2D) => void) {
    const grey = (v: number) => {
      const c = Math.round(v * 255);
      return `rgb(${c},${c},${c})`;
    };
    if (stuff.color) {
      this.color.fillStyle = this.color.strokeStyle = stuff.color;
      draw(this.color);
    }
    if (stuff.height !== undefined) {
      this.relief.fillStyle = this.relief.strokeStyle = grey(stuff.height);
      draw(this.relief);
    }
    if (stuff.rough !== undefined) {
      const [ao, rough, metal] = [stuff.ao ?? 1, stuff.rough, stuff.metal ?? 0].map((v) =>
        Math.round(v * 255),
      );
      this.stuff.fillStyle = this.stuff.strokeStyle = `rgb(${ao},${rough},${metal})`;
      draw(this.stuff);
      if (this.marks) {
        this.marks.fillStyle =
          this.marks.strokeStyle = `rgb(${stuff.pane ? 255 : 0},${stuff.own ? 255 : 0},0)`;
        draw(this.marks);
      }
    }
    if (stuff.glow && this.light) {
      this.light.fillStyle = this.light.strokeStyle = stuff.glow;
      draw(this.light);
    }
  }

  rect(x: number, y: number, w: number, h: number, stuff: Stuff) {
    this.layers(stuff, (ctx) => ctx.fillRect(x, y, w, h));
  }

  line(points: [number, number][], width: number, stuff: Stuff) {
    this.layers(stuff, (ctx) => {
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    });
  }

  shape(points: [number, number][], stuff: Stuff) {
    this.layers(stuff, (ctx) => {
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.fill();
    });
  }

  ellipse(x: number, y: number, rx: number, ry: number, turn: number, stuff: Stuff) {
    this.layers(stuff, (ctx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  /** Metal drawn out into hairlines along its longer side. */
  brushed(x: number, y: number, w: number, h: number, color: string, height: number) {
    this.rect(x, y, w, h, { color, height, ao: 0.95, rough: 0.14, metal: 0.85, own: true });
    const upright = h > w;
    for (let i = 0; i < (upright ? w : h); i++) {
      const hair: Stuff = { rough: 0.09 + this.rng() * 0.09, metal: 0.85, ao: 0.95, own: true };
      if (upright) this.rect(x + i, y, 1, h, hair);
      else this.rect(x, y + i, w, 1, hair);
    }
  }

  /** Soft vertical fade on the color layer only: grime, shade, sheen. */
  shade(x: number, y: number, w: number, h: number, from: string, to: string) {
    const g = this.color.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, from);
    g.addColorStop(1, to);
    this.color.fillStyle = g;
    this.color.fillRect(x, y, w, h);
  }

  glow(x: number, y: number, w: number, h: number, top: string, bottom: string) {
    if (!this.light) return;
    const g = this.light.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    this.light.fillStyle = g;
    this.light.fillRect(x, y, w, h);
  }

  /**
   * Soft, uneven tone: seamless noise over a grid of `cells`, each octave half
   * the size of the last. `relief` lets it shape the surface as well, and
   * `rough` wears it unevenly.
   */
  mottle(amount: number, cells: number, relief = 0, rough = 0) {
    const { w, h, rng } = this;
    const field = new Float32Array(w * h);
    [1, 0.55, 0.55 ** 2].forEach((gain, k) => addNoise(field, w, h, cells * 2 ** k, gain, rng));
    for (const [ctx, k] of [
      [this.color, amount],
      [this.relief, relief],
    ] as const) {
      if (!k) continue;
      const img = ctx.getImageData(0, 0, w, h);
      const { data } = img;
      for (let i = 0; i < field.length; i++)
        for (let c = 0; c < 3; c++) data[i * 4 + c] *= 1 + field[i] * k;
      ctx.putImageData(img, 0, 0);
    }
    if (!rough) return;
    const img = this.stuff.getImageData(0, 0, w, h);
    const { data } = img;
    for (let i = 0; i < field.length; i++)
      if (data[i * 4 + 1] > 90) data[i * 4 + 1] *= 1 + field[i] * rough;
    this.stuff.putImageData(img, 0, 0);
  }

  /** Per-pixel grain in color and relief. Smooth surfaces such as glass stay smooth. */
  grain(color: number, relief: number) {
    const { data: stuff } = this.stuff.getImageData(0, 0, this.w, this.h);
    for (const [ctx, amount] of [
      [this.color, color],
      [this.relief, relief],
    ] as const) {
      if (!amount) continue;
      const img = ctx.getImageData(0, 0, this.w, this.h);
      const { data } = img;
      for (let i = 0; i < data.length; i += 4) {
        if (stuff[i + 1] < 90) continue;
        const d = (this.rng() - 0.5) * amount * 255;
        data[i] += d;
        data[i + 1] += d;
        data[i + 2] += d;
      }
      ctx.putImageData(img, 0, 0);
    }
  }

  finish(strength: number): PbrTextures {
    const { w, h } = this;
    const pixels = (ctx: CanvasRenderingContext2D) => ctx.getImageData(0, 0, w, h).data;
    const [relief, stuff, marks] = [this.relief, this.stuff, this.marks].map((c) => c && pixels(c));
    const height = new Float32Array(w * h);
    for (let i = 0; i < height.length; i++) height[i] = relief![i * 4] / 255;
    // Whatever lies lower than its surroundings sees less sky: joints, reveals, gaps.
    const [close, wide] = [soften(height, w, h, 2), soften(height, w, h, 9)];
    const [normal, orm] = [new Uint8Array(w * h * 4), new Uint8Array(w * h * 4)];
    for (let y = 0; y < h; y++) {
      const [row, above, below] = [y * w, ((y + h - 1) % h) * w, ((y + 1) % h) * w];
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const to = ((h - 1 - y) * w + x) * 4; // data textures start at the bottom row
        const nx = (height[row + (x || w) - 1] - height[x + 1 < w ? i + 1 : row]) * strength;
        const ny = (height[below + x] - height[above + x]) * strength; // canvas y runs down
        const k = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
        const sunk =
          Math.max(0, close[i] - height[i]) * 1.5 + Math.max(0, wide[i] - height[i]) * 1.2;
        normal[to] = 127.5 + nx * k;
        normal[to + 1] = 127.5 + ny * k;
        normal[to + 2] = 127.5 + k;
        normal[to + 3] = 255 - (marks ? marks[i * 4 + 1] * (1 - MARK) : 0);
        orm[to] = stuff![i * 4] * (1 - Math.min(0.55, sunk));
        orm[to + 1] = stuff![i * 4 + 1];
        orm[to + 2] = stuff![i * 4 + 2];
        orm[to + 3] = 255 - (marks ? marks[i * 4] * (1 - MARK) : 0);
      }
    }
    return {
      map: tiling(new THREE.CanvasTexture(this.color.canvas), true),
      normal: mipped(normal, w, h),
      orm: mipped(orm, w, h),
      ...(this.light ? { emissive: tiling(new THREE.CanvasTexture(this.light.canvas), true) } : {}),
    };
  }
}

/**
 * The fine grain of cast and trowelled surfaces, for a close look: slope in red
 * and green, height in blue, hollows in alpha. It repeats without a seam, and
 * one copy serves every material for as long as the page is open.
 */
let grained: THREE.DataTexture | null = null;
export function surfaceGrain(): THREE.DataTexture {
  if (grained) return grained;
  const S = 256;
  const rng = mulberry32(4099);
  const height = new Float32Array(S * S);
  for (let k = 0; k < 5; k++) addNoise(height, S, S, 8 * 2 ** k, 0.5 * 0.62 ** k, rng);
  // Air bubbles leave round pits in concrete.
  for (let k = 0; k < 60; k++) {
    const [cx, cy, r] = [rng() * S, rng() * S, 0.8 + rng() ** 4 * 2];
    for (let y = -5; y <= 5; y++)
      for (let x = -5; x <= 5; x++) {
        const d = Math.hypot(x, y) / r;
        const at = ((Math.floor(cy) + y + S) % S) * S + ((Math.floor(cx) + x + S) % S);
        if (d < 1) height[at] -= 0.5 * (1 - d * d);
      }
  }
  const around = soften(height, S, S, 3);
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const h = (dx: number, dy: number) => height[((y + dy + S) % S) * S + ((x + dx + S) % S)];
      const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
      const i = y * S + x;
      data[i * 4] = byte(0.5 + (h(-1, 0) - h(1, 0)) * 0.7);
      data[i * 4 + 1] = byte(0.5 + (h(0, -1) - h(0, 1)) * 0.7);
      data[i * 4 + 2] = byte(0.5 + height[i] * 0.42);
      data[i * 4 + 3] = byte(1 - Math.max(0, around[i] - height[i]) * 0.9);
    }
  return (grained = mipped(data, S, S));
}

/**
 * A patch of rippled water that repeats without a seam: slope in red and green,
 * curvature in blue. It is a sum of waves that each fit the tile a whole number
 * of times. Shared like the grain above.
 */
let rippled: THREE.DataTexture | null = null;
export function waterRipples(): THREE.DataTexture {
  if (rippled) return rippled;
  const S = 256;
  const rng = mulberry32(733);
  const waves = Array.from({ length: 46 }, () => {
    const pitch = 2 + rng() ** 1.7 * 21;
    const a = rng() * Math.PI * 2;
    const [kx, ky] = [Math.round(Math.cos(a) * pitch), Math.round(Math.sin(a) * pitch)];
    return {
      kx,
      ky,
      phase: rng() * Math.PI * 2,
      size: 1 / Math.max(1, Math.hypot(kx, ky)) ** 1.35,
    };
  });
  const field = new Float32Array(S * S * 3);
  const turn = (Math.PI * 2) / S;
  for (const { kx, ky, phase, size } of waves) {
    // The sine of a sum follows from those of its parts, and there are only S of each.
    const cos = Float64Array.from({ length: S }, (_, x) => Math.cos(x * kx * turn));
    const sin = Float64Array.from({ length: S }, (_, x) => Math.sin(x * kx * turn));
    for (let y = 0, at = 0; y < S; y++) {
      const c = Math.cos(y * ky * turn + phase) * size;
      const s = Math.sin(y * ky * turn + phase) * size;
      for (let x = 0; x < S; x++, at += 3) {
        const slope = cos[x] * c - sin[x] * s;
        field[at] += slope * kx;
        field[at + 1] += slope * ky;
        field[at + 2] += (sin[x] * c + cos[x] * s) * (kx * kx + ky * ky);
      }
    }
  }
  const peak = [0, 0, 0];
  field.forEach((v, i) => (peak[i % 3] = Math.max(peak[i % 3], Math.abs(v))));
  const data = new Uint8Array(S * S * 4).fill(255);
  for (let i = 0; i < S * S; i++)
    for (let c = 0; c < 3; c++)
      data[i * 4 + c] = Math.round(127.5 + (field[i * 3 + c] / peak[c]) * 127.5);
  return (rippled = mipped(data, S, S));
}

/* ------------------------------------------------------------------ */
/* Facades                                                             */
/* ------------------------------------------------------------------ */

/** One facade tile covers this many window bays and storeys. */
export const FACADE_BAYS = 8;
export const FACADE_FLOORS = 4;
export const BAY_WIDTH = 3.2;

const CELL = 128;

/** Rooms behind a window, lit warm or dark. */
function interior(rng: Rng, share: number): [string, string] | null {
  if (rng() > share) return null;
  const level = 0.3 + rng() * 0.7;
  const tone = (k: number) =>
    `rgb(${[255, 196, 124].map((v) => Math.round(v * level * k)).join(',')})`;
  return [tone(1), tone(0.45)];
}

/**
 * Panes count as mostly metallic, so their color is how much sky they mirror
 * rather than paint: clear house windows near 105, coated tower glass near 165.
 */
const glass = (rng: Rng, mirror: number) => {
  const v = mirror + (rng() - 0.5) * 30;
  return `rgb(${v - 9},${v + 1},${v + 7})`;
};

export function createFacade(kind: FacadeKind, seed = 913): PbrTextures {
  const p = new Painter(
    CELL * FACADE_BAYS,
    CELL * FACADE_FLOORS,
    seed + kind.length * 101,
    // Near-white walls: the palette color multiplies in per building.
    { color: '#eeebe6', height: 0.5, ao: 1, rough: 0.9, metal: 0 },
    true,
  );
  const { rng } = p;
  const window = (
    x: number,
    y: number,
    w: number,
    h: number,
    lit: number,
    options: { frame: string; panes: [number, number]; metal?: number; bright?: number },
  ) => {
    const { frame, panes, metal = 0.85, bright = 112 } = options;
    // Reveal: the wall's thickness, shaded at the top and one side.
    p.rect(x - 4, y - 4, w + 8, h + 8, { color: '#8d8982', height: 0.3, ao: 0.55, rough: 0.9 });
    p.rect(x, y, w, h, { color: frame, height: 0.42, ao: 0.85, rough: 0.5, own: true });
    const [cols, rows] = panes;
    const gw = (w - 4 * (cols + 1)) / cols;
    const gh = (h - 4 * (rows + 1)) / rows;
    const light = interior(rng, lit);
    for (let c = 0; c < cols; c++)
      for (let r = 0; r < rows; r++) {
        const gx = x + 4 + c * (gw + 4);
        const gy = y + 4 + r * (gh + 4);
        // Panes never sit perfectly flush, which is what makes real glass glitter.
        p.rect(gx, gy, gw, gh, {
          color: glass(rng, bright),
          height: 0.2 + rng() * 0.03,
          ao: 0.9,
          rough: 0.08 + rng() * 0.07,
          metal,
          pane: true,
        });
        p.shade(gx, gy, gw, gh, 'rgba(255,255,255,0.10)', 'rgba(10,16,22,0.24)');
        if (light) p.glow(gx, gy, gw, gh, light[0], light[1]);
      }
  };

  // Weathering under everything else.
  for (let i = 0; i < 46; i++)
    p.shade(
      rng() * p.w,
      rng() * p.h,
      3 + rng() * 16,
      50 + rng() * 150,
      `rgba(70,64,56,${0.025 + rng() * 0.05})`,
      'rgba(70,64,56,0)',
    );

  if (kind === 'brick' || kind === 'factory') {
    for (let y = 0; y < p.h; y += 5.333)
      for (let x = Math.round(y / 5.333) % 2 ? -8 : 0; x < p.w; x += 16) {
        const v = 196 + rng() * 56;
        p.rect(x + 0.7, y + 0.7, 14.6, 4, {
          color: `rgb(${v},${v - 8 - rng() * 14},${v - 14 - rng() * 18})`,
          height: 0.56 + rng() * 0.08,
          rough: 0.92,
        });
      }
  } else if (kind === 'stone') {
    for (let y = 0; y < p.h; y += 16)
      for (let x = (y / 16) % 2 ? -16 : 0; x < p.w; x += 32) {
        const v = 186 + rng() * 58;
        p.rect(x + 1, y + 1, 30, 14, {
          color: `rgb(${v},${v - 5},${v - 14})`,
          height: 0.5 + rng() * 0.18,
          rough: 0.94,
        });
      }
  } else if (kind === 'boards') {
    for (let x = 0; x < p.w; x += 8) {
      const v = 214 + rng() * 34;
      p.rect(x, 0, 7, p.h, {
        color: `rgb(${v},${v},${v - 4})`,
        height: 0.5 + rng() * 0.06,
        rough: 0.8,
      });
      p.rect(x + 7, 0, 1, p.h, { color: '#7d7870', height: 0.3, ao: 0.6, rough: 0.95 });
    }
  }

  for (let r = 0; r < FACADE_FLOORS; r++) {
    for (let c = 0; c < FACADE_BAYS; c++) {
      const x = c * CELL;
      const y = r * CELL;
      switch (kind) {
        case 'curtain': {
          // Spandrel hides the floor slab; the rest is glass.
          const light = interior(rng, 0.4);
          for (const half of [0, 64])
            p.rect(x + half, y, 64, CELL, {
              color: glass(rng, 164),
              height: 0.3 + rng() * 0.04,
              rough: 0.08 + rng() * 0.05,
              metal: 0.85,
              pane: true,
            });
          p.shade(x, y, CELL, 98, 'rgba(255,255,255,0.10)', 'rgba(8,14,20,0.14)');
          p.rect(x, y + 98, CELL, 30, { color: '#a7b0b5', height: 0.36, rough: 0.18, metal: 0.4 });
          if (light) {
            p.glow(x, y + 4, CELL, 94, light[0], light[1]);
            // Ceiling fittings read as bright strips from the street.
            p.rect(x + 18, y + 9, 36, 3, { glow: '#fff6e2' });
            p.rect(x + 76, y + 9, 36, 3, { glow: '#fff6e2' });
          }
          for (const [mx, mw] of [
            [x, 7],
            [x + 62, 4],
          ])
            p.brushed(mx, y, mw, CELL, '#c6cbce', 0.8);
          for (const [my, mh] of [
            [y, 4],
            [y + 96, 4],
          ])
            p.brushed(x, my, CELL, mh, '#b9bfc3', 0.72);
          break;
        }
        case 'ribbon': {
          p.rect(x, y + 84, CELL, 44, { color: '#f0eeea', height: 0.72, rough: 0.82 });
          p.rect(x, y + 82, CELL, 3, { color: '#a9a59d', height: 0.85, ao: 0.8, rough: 0.7 });
          p.rect(x, y, CELL, 8, { color: '#8a8780', height: 0.4, ao: 0.5, rough: 0.9 });
          const light = interior(rng, 0.42);
          for (const third of [0, 42, 84])
            p.rect(x + third, y + 8, 44, 74, {
              color: glass(rng, 138),
              height: 0.24 + rng() * 0.03,
              ao: 0.9,
              rough: 0.08 + rng() * 0.05,
              metal: 0.85,
              pane: true,
            });
          p.shade(x, y + 8, CELL, 74, 'rgba(12,16,20,0.26)', 'rgba(255,255,255,0.08)');
          if (light) p.glow(x, y + 8, CELL, 74, light[0], light[1]);
          for (const mx of [x, x + 42, x + 84]) p.brushed(mx, y + 8, 4, 74, '#8b9094', 0.5);
          p.rect(x + CELL - 1, y + 84, 1, 44, {
            color: '#b4b0a8',
            height: 0.5,
            ao: 0.8,
            rough: 0.9,
          });
          break;
        }
        case 'panel': {
          for (let k = 0; k < 2; k++)
            p.rect(x + k * 64 + 1, y + 1, 62, CELL - 2, {
              color: k ? '#e6e8ea' : '#d9dcdf',
              height: 0.5 + rng() * 0.05,
              rough: 0.42 + rng() * 0.12,
              metal: 0.55,
            });
          if (rng() < 0.72)
            window(x + 12, y + 30, CELL - 24, 52, 0.5, {
              frame: '#2a2d31',
              panes: [3, 1],
              bright: 104,
            });
          else
            for (let k = 0; k < 7; k++)
              p.rect(x + 20, y + 34 + k * 7, CELL - 40, 4, {
                color: '#6a6e73',
                height: 0.3,
                ao: 0.6,
                rough: 0.5,
                metal: 0.6,
              });
          break;
        }
        case 'punched':
        case 'boards':
        case 'brick': {
          p.rect(x, y + 124, CELL, 2, {
            color: 'rgba(96,90,80,0.35)',
            height: 0.42,
            ao: 0.85,
            rough: 0.92,
          });
          const old = kind !== 'punched';
          const w = old ? 52 : 66;
          const h = old ? 74 : 70;
          const wx = x + (CELL - w) / 2;
          const wy = y + 26;
          window(wx, wy, w, h, 0.4, {
            frame: old ? '#efece4' : '#5b5e60',
            panes: old ? [2, 3] : [2, 1],
          });
          p.rect(wx - 7, wy + h + 3, w + 14, 7, {
            color: '#cbc7be',
            height: 0.82,
            rough: 0.8,
            own: true,
          });
          p.rect(wx - 7, wy + h + 10, w + 14, 3, {
            color: '#8f8a80',
            height: 0.45,
            ao: 0.6,
            rough: 0.9,
          });
          p.shade(wx - 2, wy + h + 12, w + 4, 22, 'rgba(66,60,52,0.2)', 'rgba(66,60,52,0)');
          if (kind === 'brick')
            p.rect(wx - 8, wy - 13, w + 16, 9, {
              color: '#c4beb2',
              height: 0.7,
              rough: 0.8,
              own: true,
            });
          break;
        }
        case 'stone': {
          if ((c + r * 3) % 4) break;
          const light = interior(rng, 0.6);
          p.rect(x + 50, y + 34, 28, 60, { color: '#cfc7b6', height: 0.7, rough: 0.9 });
          p.rect(x + 57, y + 40, 14, 50, {
            color: '#1d1b19',
            height: 0.05,
            ao: 0.4,
            rough: 0.8,
            pane: true,
          });
          if (light) p.glow(x + 57, y + 40, 14, 50, light[0], light[1]);
          break;
        }
        case 'factory': {
          window(x + 22, y + 14, CELL - 44, 98, 0.3, {
            frame: '#3b3f40',
            panes: [4, 5],
            metal: 0.7,
            bright: 118,
          });
          p.rect(x + 14, y + 114, CELL - 28, 7, { color: '#cfcac0', height: 0.8, rough: 0.85 });
          break;
        }
        case 'halftimber': {
          const beam = { color: '#4b3626', height: 0.74, ao: 0.95, rough: 0.88, own: true };
          if ((c + r) % 2 === 0) {
            p.line(
              [
                [x + 8, y + 120],
                [x + 56, y + 12],
              ],
              10,
              beam,
            );
            p.line(
              [
                [x + 120, y + 120],
                [x + 72, y + 12],
              ],
              10,
              beam,
            );
          } else {
            window(x + 40, y + 34, 48, 50, 0.6, {
              frame: '#3f2e21',
              panes: [3, 3],
              metal: 0.7,
              bright: 100,
            });
            p.rect(x, y + 92, CELL, 8, beam);
          }
          p.rect(x, y, 11, CELL, beam);
          p.rect(x + 60, y, 8, (c + r) % 2 ? 30 : CELL, beam);
          p.rect(x, y, CELL, 11, beam);
          p.rect(x, y + 116, CELL, 12, beam);
          break;
        }
        case 'screens': {
          const post = { color: '#5a4332', height: 0.78, ao: 0.95, rough: 0.75, own: true };
          const light = interior(rng, 0.62);
          p.rect(x + 8, y + 22, CELL - 16, 74, {
            color: '#f7f2e4',
            height: 0.4,
            ao: 0.9,
            rough: 0.8,
            pane: true,
          });
          if (light) p.glow(x + 8, y + 22, CELL - 16, 74, light[0], light[0]);
          for (let k = 1; k < 6; k++)
            p.rect(x + 8 + k * 18.6, y + 22, 2.5, 74, { ...post, height: 0.55 });
          for (let k = 1; k < 4; k++)
            p.rect(x + 8, y + 22 + k * 18.5, CELL - 16, 2.5, { ...post, height: 0.55 });
          for (let k = 0; k < 16; k++)
            p.rect(x + 8 + k * 7, y + 99, 4, 26, { ...post, height: 0.6 });
          p.rect(x, y, 9, CELL, post);
          p.rect(x, y + 13, CELL, 9, post);
          p.rect(x, y + 95, CELL, 5, post);
          p.rect(x, y + 122, CELL, 6, post);
          break;
        }
        case 'classic': {
          for (let k = 0; k < 8; k++)
            p.rect(x, y + k * 16, CELL, 1.5, { color: 'rgba(120,112,98,0.3)', height: 0.4 });
          const [wx, wy, w, h] = [x + 41, y + 18, 46, 88];
          const trim = { color: '#dcd8ce', height: 0.68, rough: 0.8, own: true };
          p.rect(wx - 9, wy - 6, w + 18, h + 8, trim);
          window(wx, wy, w, h, 0.42, { frame: '#f2efe8', panes: [2, 4], bright: 104 });
          // A small cornice over each window, and an iron rail across its foot.
          p.rect(wx - 14, wy - 14, w + 28, 8, { ...trim, height: 0.92 });
          p.shade(wx - 12, wy - 6, w + 24, 7, 'rgba(40,36,30,0.4)', 'rgba(40,36,30,0)');
          const iron = {
            color: '#26282a',
            height: 0.8,
            ao: 0.9,
            rough: 0.5,
            metal: 0.4,
            own: true,
          };
          for (let k = 0; k <= 10; k++) p.rect(wx - 6 + k * 5.6, wy + h - 30, 1.6, 30, iron);
          p.rect(wx - 8, wy + h - 32, w + 16, 3, iron);
          p.rect(x, y + 118, CELL, 6, { ...trim, height: 0.86 });
          p.shade(x, y + 124, CELL, 4, 'rgba(50,46,38,0.45)', 'rgba(50,46,38,0.1)');
          break;
        }
        case 'concrete': {
          // The frame stands proud of the infill, and rain runs down it.
          p.rect(x, y, CELL, CELL, {
            color: ['#f3f0e9', '#e6e2d8', '#dcdad4'][(c * 5 + r * 3) % 3],
            height: 0.42,
            ao: 0.95,
            rough: 0.88,
          });
          window(x + 22, y + 30, CELL - 44, 50, 0.44, {
            frame: '#8e9496',
            panes: [3, 1],
            bright: 104,
          });
          p.rect(x + 16, y + 82, CELL - 32, 5, { color: '#c9c5bb', height: 0.74, rough: 0.86 });
          p.shade(x + 18, y + 87, CELL - 36, 26, 'rgba(62,58,50,0.26)', 'rgba(62,58,50,0)');
          const frame = { color: '#b7b4ac', height: 0.78, ao: 1, rough: 0.9 };
          p.rect(x, y + 112, CELL, 16, frame);
          if (c % 2 === 0) p.rect(x, y, 13, CELL, frame);
          p.shade(x, y, CELL, 9, 'rgba(38,36,32,0.42)', 'rgba(38,36,32,0)');
          break;
        }
        case 'warehouse': {
          for (let k = 0; k < 16; k++) {
            const sheet = { ao: 0.95, rough: 0.7, metal: 0.25 };
            p.rect(x + k * 8, y, 5, CELL, { ...sheet, color: '#e4e6e6', height: 0.62 });
            p.rect(x + k * 8 + 5, y, 3, CELL, { ...sheet, color: '#c4c8c9', height: 0.4, ao: 0.8 });
          }
          p.rect(x, y + 126, CELL, 2, { color: '#a4a8a8', height: 0.3, ao: 0.7, rough: 0.8 });
          if (r === 0)
            p.rect(x + 2, y + 22, CELL - 4, 34, {
              color: glass(rng, 128),
              height: 0.55,
              rough: 0.17,
              metal: 0.4,
              pane: true,
            });
          break;
        }
        case 'shops': {
          p.rect(x, y, CELL, CELL, { color: '#cfcbc2', height: 0.6, rough: 0.84 });
          const [wx, wy, w, h] = [x + 10, y + 34, CELL - 20, 80];
          window(wx, wy, w, h, 0.85, {
            frame: ['#2b2d2f', '#4a3a2e', '#33413c', '#3a3f47'][(c + r) % 4],
            panes: [(c + r) % 3 ? 2 : 3, 1],
            bright: 100,
          });
          // Name board, in the muted colors a high street settles on.
          p.rect(x + 5, y + 8, CELL - 10, 21, {
            color: ['#2f4a45', '#7a3b30', '#2c3a55', '#c9b48a', '#50555a', '#5d4a63', '#8a6a3c'][
              Math.floor(rng() * 7)
            ],
            height: 0.8,
            rough: 0.7,
            own: true,
          });
          p.rect(x + 24 + rng() * 20, y + 15, 40 + rng() * 24, 6, {
            color: '#efe9dc',
            height: 0.86,
            rough: 0.7,
            own: true,
          });
          p.shade(x, y + 29, CELL, 6, 'rgba(24,22,20,0.55)', 'rgba(24,22,20,0)');
          p.rect(x + 8, y + 116, CELL - 16, 12, { color: '#6d6a66', height: 0.5, rough: 0.72 });
          break;
        }
      }
    }
  }
  if (kind !== 'curtain') p.mottle(0.05, 6, 0, 0.09);
  p.grain(0.035, kind === 'curtain' || kind === 'panel' ? 0 : 0.03);
  return p.finish(2.2);
}

/* ------------------------------------------------------------------ */
/* Roofs, pavement, ground                                             */
/* ------------------------------------------------------------------ */

export type SurfaceKind =
  'membrane' | 'tiles' | 'asphalt' | 'sidewalk' | 'masonry' | 'dirt' | 'grass' | 'rock';

/** Metres one tile of a surface covers. */
export const SURFACE_METERS: Record<SurfaceKind, number> = {
  membrane: 5,
  tiles: 3,
  asphalt: 7,
  sidewalk: 3.6,
  masonry: 3,
  dirt: 1, // dirt roads map across their width instead
  grass: 7,
  rock: 11,
};

export function createSurface(kind: SurfaceKind, seed = 617): PbrTextures {
  const S = 512;
  const base = {
    membrane: { color: '#d9d6cf', height: 0.5, ao: 1, rough: 0.93, metal: 0 },
    tiles: { color: '#8d8880', height: 0.3, ao: 0.6, rough: 0.9, metal: 0 },
    asphalt: { color: '#c4c3c1', height: 0.5, ao: 1, rough: 0.9, metal: 0 },
    sidewalk: { color: '#a8a49b', height: 0.45, ao: 0.86, rough: 0.95, metal: 0 },
    masonry: { color: '#a19a8d', height: 0.34, ao: 0.8, rough: 0.95, metal: 0 },
    dirt: { color: '#a4906f', height: 0.5, ao: 1, rough: 0.98, metal: 0 },
    grass: { color: '#b9b9b0', height: 0.4, ao: 0.9, rough: 0.96, metal: 0 },
    rock: { color: '#c2beb7', height: 0.45, ao: 0.95, rough: 0.92, metal: 0 },
  }[kind];
  const p = new Painter(S, S, seed + kind.length * 37, base);
  const { rng } = p;
  const blot = (color: string, count: number, size: number, rough?: number) => {
    for (let i = 0; i < count; i++) {
      const [x, y, r] = [rng() * S, rng() * S, size * (0.4 + rng())];
      const turn = rng() * 3;
      const squash = 0.4 + rng() * 0.6;
      // Repeat across the seams so the tile stays invisible.
      for (const ox of [-S, 0, S])
        for (const oy of [-S, 0, S])
          if (x + ox > -r && x + ox < S + r && y + oy > -r && y + oy < S + r)
            p.ellipse(x + ox, y + oy, r, r * squash, turn, { color, ...(rough ? { rough } : {}) });
    }
  };
  const crack = (points: number, stuff: Stuff, width: number) => {
    let [x, y] = [rng() * S, rng() * S];
    let heading = rng() * 6.28;
    const path: [number, number][] = [[x, y]];
    for (let i = 0; i < points; i++) {
      heading += (rng() - 0.5) * 1.1;
      x += Math.cos(heading) * (8 + rng() * 16);
      y += Math.sin(heading) * (8 + rng() * 16);
      path.push([x, y]);
    }
    for (const ox of [-S, 0, S])
      for (const oy of [-S, 0, S])
        p.line(
          path.map(([a, b]) => [a + ox, b + oy]),
          width,
          stuff,
        );
  };

  if (kind === 'membrane') {
    p.mottle(0.1, 5, 0.05, 0.08);
    for (const x of [0, S / 2])
      p.rect(x, 0, 3, S, { color: '#a9a59c', height: 0.66, ao: 0.9, rough: 0.85 });
    p.grain(0.07, 0.12);
  } else if (kind === 'tiles') {
    const rows = 16;
    const cols = 16;
    const [w, h] = [S / cols, S / rows];
    for (let r = 0; r < rows; r++)
      for (let c = -1; c < cols; c++) {
        const x = c * w + (r % 2 ? w / 2 : 0);
        const v = 176 + rng() * 70;
        // Each course rises toward its lower edge and shades the next one.
        for (let k = 0; k < 6; k++)
          p.rect(x + 1, r * h + (k * h) / 6, w - 2, h / 6 + 1, {
            color: `rgb(${v - 4 * (5 - k)},${v - 4 * (5 - k)},${v - 4 * (5 - k)})`,
            height: 0.42 + k * 0.09,
            ao: 0.75 + k * 0.05,
            rough: 0.78 + rng() * 0.08,
          });
      }
    p.mottle(0.07, 4, 0, 0.08);
    p.grain(0.06, 0.04);
  } else if (kind === 'asphalt') {
    // Low sun turns the slightest change of gloss into a stain, and these repeat.
    p.mottle(0.03, 6, 0.02, 0.025);
    // Pale stone chips in dark binder.
    for (let i = 0; i < 6400; i++) {
      const v = 120 + rng() * 135;
      p.rect(rng() * S, rng() * S, 1 + rng() * 1.6, 1 + rng() * 1.6, {
        color: `rgba(${v},${v - 1},${v - 5},0.4)`,
        height: 0.4 + rng() * 0.3,
      });
    }
    // Cracks and repairs would give the repeat away; pavementShader adds those.
    blot('rgba(40,40,42,0.06)', 7, 7);
    p.grain(0.07, 0.1);
  } else if (kind === 'sidewalk') {
    const n = 6;
    const w = S / n;
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        const v = 196 + rng() * 34;
        p.rect(c * w + 1.5, r * w + 1.5, w - 3, w - 3, {
          color: `rgb(${v},${v - 2},${v - 8})`,
          height: 0.56 + rng() * 0.05,
          ao: 1,
          rough: 0.86 + rng() * 0.08,
        });
      }
    p.mottle(0.09, 5, 0, 0.1);
    blot('rgba(60,58,54,0.16)', 14, 2.4); // chewing gum
    p.grain(0.05, 0.05);
  } else if (kind === 'masonry') {
    // Courses of cut stone, each block of its own length and tone.
    const courses = 8;
    const h = S / courses;
    for (let r = 0; r < courses; r++) {
      const cuts = [rng() * S];
      const left = () => cuts[0] + S - cuts[cuts.length - 1];
      while (left() > 172) cuts.push(cuts[cuts.length - 1] + Math.min(88 + rng() * 84, left() / 2));
      cuts.push(cuts[0] + S);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const v = 196 + rng() * 44;
        const warm = rng() * 12;
        const block = {
          color: `rgb(${v},${v - 3 - warm * 0.4},${v - 10 - warm})`,
          height: 0.52 + rng() * 0.12,
          ao: 1,
          rough: 0.84 + rng() * 0.08,
        };
        for (const ox of [-S, 0])
          p.rect(cuts[i] + 1.5 + ox, r * h + 1.5, cuts[i + 1] - cuts[i] - 3, h - 3, block);
      }
    }
    p.mottle(0.12, 7, 0.1, 0.06);
    blot('rgba(74,70,62,0.1)', 16, 22);
    p.grain(0.08, 0.14);
  } else if (kind === 'dirt') {
    p.mottle(0.16, 5, 0.2, 0.05);
    for (const x of [S * 0.27, S * 0.73])
      p.rect(x - 34, 0, 68, S, {
        color: 'rgba(84,68,46,0.24)',
        height: 0.36,
        ao: 0.92,
        rough: 0.9,
      });
    for (let i = 0; i < 260; i++) {
      const v = 130 + rng() * 80;
      p.ellipse(rng() * S, rng() * S, 1.5 + rng() * 4, 1.2 + rng() * 3, rng() * 3, {
        color: `rgba(${v},${v - 12},${v - 34},0.55)`,
        height: 0.6 + rng() * 0.2,
        rough: 0.92,
      });
    }
    for (const x of [0, S - 22])
      for (let i = 0; i < 260; i++)
        p.rect(x + rng() * 22, rng() * S, 1.5, 5 + rng() * 9, {
          color: `rgba(86,104,52,${0.3 + rng() * 0.4})`,
          height: 0.7,
        });
    p.grain(0.08, 0.1);
  } else if (kind === 'grass') {
    // Turf from above: short strokes that lie every way, dark gaps between tufts.
    for (let i = 0; i < 15000; i++) {
      const v = 92 + rng() ** 1.4 * 160;
      const [x, y] = [rng() * S, rng() * S];
      const a = rng() * 6.28;
      const l = 4 + rng() * 7;
      p.line(
        [
          [x, y],
          [x + Math.cos(a) * l, y + Math.sin(a) * l],
        ],
        1.2,
        {
          color: `rgba(${v},${v},${v * 0.9},0.55)`,
          height: 0.25 + rng() * 0.65,
        },
      );
    }
    p.mottle(0.1, 9, 0.25);
    p.grain(0.06, 0.06);
  } else {
    // Weathered layers, each broken into blocks of its own length, tone and depth.
    for (let y = 0; y < S;) {
      let deep = 10 + rng() ** 2 * 64;
      if (S - y - deep < 10) deep = S - y;
      const [tone, set] = [150 + rng() * 60, 0.34 + rng() * 0.22];
      const start = rng() * S;
      for (let x = start; x < start + S;) {
        let long = 18 + rng() * 40 + deep * (0.6 + rng() * 2);
        if (start + S - x - long < 18) long = start + S - x;
        const v = tone + (rng() - 0.5) * 34;
        const jag = () => (rng() - 0.5) * Math.min(9, deep * 0.3);
        const [a, b, c, d] = [jag(), jag(), jag(), jag()];
        const outline: [number, number][] = [
          [x + 0.8, y + Math.max(0, a)],
          [x + long * 0.4, y + Math.max(0, b)],
          [x + long - 0.8, y + Math.max(0, c)],
          [x + long - 0.8 + d * 0.5, y + deep - 1.2],
          [x + 0.8 + a * 0.5, y + deep - 1.2 - Math.abs(d) * 0.4],
        ];
        for (const ox of [-S, 0])
          p.shape(
            outline.map(([px, py]) => [px + ox, py]),
            {
              color: `rgb(${v},${v - 5},${v - 14})`,
              height: set + rng() * 0.26,
              ao: 1,
              rough: 0.86 + rng() * 0.1,
            },
          );
        x += long;
      }
      y += deep;
    }
    p.mottle(0.16, 6, 0.24, 0.08);
    for (let i = 0; i < 70; i++)
      crack(2, { color: 'rgba(62,56,48,0.3)', height: 0.3, ao: 0.8, rough: 0.95 }, 0.8);
    p.grain(0.1, 0.16);
  }
  return p.finish(kind === 'tiles' ? 3 : kind === 'grass' ? 1.6 : 1.3);
}

/** Metres of railing in one tile, and where in its height each kind of guard is drawn. */
export const GUARD_METERS = 1.2;
export const GUARDS = { bars: [0.01, 0.49], glass: [0.6, 0.9] } as const;

/** Balcony guards seen through: iron bars in the lower half, a sheet of glass in the upper. */
export function createGuards(): THREE.DataTexture {
  const S = 128;
  const bars = 10;
  const data = new Uint8Array(S * S * 4).fill(255);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const bar = ((x + 0.5) / S) * bars;
      const iron = Math.abs((bar % 1) - 0.5) < 0.1 || (y < S / 2 && y % (S / 2) < 5);
      data[(y * S + x) * 4 + 3] = y >= S / 2 ? 40 : iron ? 255 : 0;
    }
  return mipped(data, S, S);
}

/* ------------------------------------------------------------------ */
/* Trees                                                               */
/* ------------------------------------------------------------------ */

export type BarkKind = 'furrowed' | 'plated' | 'ringed';

export function createBark(kind: BarkKind, seed = 71): PbrTextures {
  const [W, H] = [256, 512];
  const p = new Painter(W, H, seed + kind.length, {
    color: kind === 'plated' ? '#6d5a4a' : '#a89c8c',
    height: 0.35,
    ao: 0.7,
    rough: 0.95,
    metal: 0,
  });
  const { rng } = p;
  if (kind === 'furrowed') {
    // Oak: long interlocking ridges.
    for (let i = 0; i < 90; i++) {
      const x = rng() * W;
      const y = rng() * H;
      const v = 150 + rng() * 80;
      const len = 40 + rng() * 120;
      const path: [number, number][] = [];
      for (let k = 0; k <= 6; k++) path.push([x + Math.sin(k * 1.3 + i) * 5, y + (k / 6) * len]);
      for (const ox of [-W, 0, W])
        for (const oy of [-H, 0])
          p.line(
            path.map(([a, b]) => [a + ox, b + oy]),
            5 + rng() * 6,
            {
              color: `rgb(${v},${v - 10},${v - 24})`,
              height: 0.6 + rng() * 0.35,
              ao: 1,
              rough: 0.92,
            },
          );
    }
  } else if (kind === 'plated') {
    // Pine: tall flakes of bark with dark seams between them.
    for (let i = 0; i < 230; i++) {
      const v = 128 + rng() * 84;
      const x = rng() * W;
      const y = rng() * H;
      const [rx, ry, turn] = [7 + rng() * 8, 16 + rng() * 20, (rng() - 0.5) * 0.3];
      for (const ox of [-W, 0, W])
        for (const oy of [-H, 0, H])
          p.ellipse(x + ox, y + oy, rx, ry, turn, {
            color: `rgb(${v + 6},${v - 8},${v - 24})`,
            height: 0.5 + rng() * 0.45,
            ao: 1,
            rough: 0.9,
          });
    }
  } else {
    // Palm: the scars old fronds leave behind.
    for (let y = 0; y < H; y += 20) {
      const v = 160 + rng() * 50;
      p.rect(0, y, W, 13, {
        color: `rgb(${v},${v - 10},${v - 30})`,
        height: 0.72,
        ao: 1,
        rough: 0.94,
      });
      p.rect(0, y + 13, W, 4, { color: '#6e6353', height: 0.15, ao: 0.5, rough: 0.98 });
    }
  }
  p.grain(0.1, 0.1);
  return p.finish(3);
}

export type LeafKind = 'broad' | 'needle' | 'frond';

/**
 * A sprig of leaves on transparent ground. The empty pixels carry the average
 * leaf color, otherwise distant trees pick up black outlines.
 */
export function createLeaves(kind: LeafKind, seed = 5): THREE.DataTexture {
  const S = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const rng = mulberry32(seed + kind.length);
  // Near-white greens: the species color multiplies in per tree.
  const tone = (l: number) => `rgb(${l * 0.86},${l},${l * 0.72})`;

  const leaf = (x: number, y: number, a: number, len: number, wide: number, l: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.fillStyle = tone(l);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * 0.3, -wide, len * 0.75, -wide * 0.8, len, 0);
    ctx.bezierCurveTo(len * 0.75, wide * 0.8, len * 0.3, wide, 0, 0);
    ctx.fill();
    ctx.strokeStyle = tone(l * 0.72);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(len * 0.92, 0);
    ctx.stroke();
    ctx.restore();
  };

  if (kind === 'broad') {
    // Twigs fan out from the bottom centre; leaves alternate along each one.
    for (let t = 0; t < 9; t++) {
      const a = -Math.PI / 2 + (t - 4) * 0.33 + (rng() - 0.5) * 0.2;
      const len = S * (0.6 + rng() * 0.28);
      ctx.strokeStyle = 'rgb(120,104,80)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(S / 2, S * 0.96);
      ctx.lineTo(S / 2 + Math.cos(a) * len, S * 0.96 + Math.sin(a) * len);
      ctx.stroke();
      for (let k = 2; k < 19; k++) {
        const d = (k / 18) * len;
        const side = k % 2 ? 1 : -1;
        leaf(
          S / 2 + Math.cos(a) * d,
          S * 0.96 + Math.sin(a) * d,
          a + side * (0.7 + rng() * 0.5),
          17 + rng() * 11,
          5 + rng() * 3,
          150 + rng() * 105,
        );
      }
    }
  } else if (kind === 'needle') {
    // One flat spray: a central twig with side twigs, all bristling, and sky
    // showing between them.
    ctx.lineCap = 'round';
    const bristle = (x0: number, y0: number, a: number, len: number, needle: number) => {
      ctx.strokeStyle = 'rgb(118,100,78)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + Math.cos(a) * len, y0 + Math.sin(a) * len);
      ctx.stroke();
      for (let d = 0; d < len; d += 1.9)
        for (const side of [-1, 1]) {
          const b = a + side * (0.62 + rng() * 0.45);
          const n = needle * (1 - (d / len) * 0.35) * (0.7 + rng() * 0.5);
          const x = x0 + Math.cos(a) * d;
          const y = y0 + Math.sin(a) * d;
          ctx.strokeStyle = tone(118 + rng() * 130);
          ctx.lineWidth = 1.35;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(b) * n, y + Math.sin(b) * n);
          ctx.stroke();
        }
    };
    bristle(S / 2, S - 2, -Math.PI / 2, S * 0.96, 13);
    const twigs = 9;
    for (let k = 0; k < twigs; k++) {
      const y = S * (0.94 - k * 0.098);
      // Widest a third of the way out, narrowing to the tip.
      const reach = S * 0.47 * (k < 2 ? 0.62 + k * 0.2 : 1 - ((k - 2) / (twigs - 1)) * 0.95);
      for (const side of [-1, 1]) {
        const a = -Math.PI / 2 + side * (0.86 + rng() * 0.16);
        const from = y + (side > 0 ? S * 0.045 : 0);
        const len = reach * (0.86 + rng() * 0.2);
        bristle(S / 2, from, a, len, 11);
        // Each side twig forks once.
        if (len > 40) {
          const at = 0.45 + rng() * 0.15;
          bristle(
            S / 2 + Math.cos(a) * len * at,
            from + Math.sin(a) * len * at,
            a - side * 0.5,
            len * 0.4,
            9,
          );
        }
      }
    }
  } else {
    // Palm frond: leaflets down both sides of a midrib, base at the bottom.
    ctx.strokeStyle = 'rgb(190,196,140)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(S / 2, S);
    ctx.lineTo(S / 2, 4);
    ctx.stroke();
    for (let k = 0; k < 34; k++) {
      const y = S - 8 - k * 7.2;
      const reach = S * 0.48 * Math.sin(Math.PI * (0.14 + 0.82 * (k / 34)));
      for (const side of [-1, 1])
        leaf(S / 2, y, -Math.PI / 2 + side * (1.05 - k * 0.012), reach, 4.6, 140 + rng() * 105);
    }
  }

  const { data } = ctx.getImageData(0, 0, S, S);
  let [r, g, b, n] = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4)
    if (data[i + 3] > 200) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
  const pixels = new Uint8Array(data.length);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const from = (y * S + x) * 4;
      const to = ((S - 1 - y) * S + x) * 4; // data textures start at the bottom row
      const a = data[from + 3];
      const mix = a / 255;
      pixels[to] = data[from] * mix + (r / n) * (1 - mix);
      pixels[to + 1] = data[from + 1] * mix + (g / n) * (1 - mix);
      pixels[to + 2] = data[from + 2] * mix + (b / n) * (1 - mix);
      pixels[to + 3] = a;
    }
  const texture = new THREE.DataTexture(pixels, S, S, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
