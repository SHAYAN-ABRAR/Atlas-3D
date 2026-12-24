import * as THREE from 'three';
import type { BuildingStyleDef, MaterialOverrideDef } from '@/config/constants';
import { mulberry32, type Rng } from '@/lib/rng';
import { hashString } from '@/lib/utils';
import type { BuildingInstance, BuildingStyle } from '@/types/world';
import { MeshBuilder, rgb, type Rgb, type Vec3 } from './mesh-builder';
import { BAY_WIDTH, FACADE_BAYS, FACADE_FLOORS, SURFACE_METERS, type FacadeKind } from './textures';

export interface ArchitectureMeshes {
  facades: [FacadeKind, THREE.BufferGeometry][];
  /** Flat roofs. */
  membrane: THREE.BufferGeometry | null;
  /** Pitched roofs. */
  tiles: THREE.BufferGeometry | null;
  /** Everything with its own material: parapets, plant, balconies, doors. */
  details: THREE.BufferGeometry | null;
}

export interface ArchitectureOptions {
  styleId: BuildingStyle;
  style: BuildingStyleDef;
  override: MaterialOverrideDef | null;
  /** Construction animation per building: delay in seconds and starting share of the height. */
  growth?: (b: BuildingInstance) => { delay: number; from: number };
}

/** Buildings that get every railing and fin; the next ring gets rooftops only. */
const FULL_DETAIL = 260;
const MEDIUM_DETAIL = 1100;

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const scale = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];

const WHITE = rgb('#ffffff');
const METAL = rgb('#a9aeb1');
const DARK_METAL = rgb('#4b4f52');
const VOID = rgb('#17191b');
const CONCRETE = rgb('#a5a29b');
const FOUNDATION = rgb('#7d7a73');
const GLASS = rgb('#5e6c74');
const WARM = rgb('#ffcf8f');
const BRICKS = ['#93685a', '#7f594c', '#a17f6a', '#6f5a50'];

/** One vertical face of a volume, in the building's own frame. */
interface Face {
  nx: number;
  nz: number;
  tx: number;
  tz: number;
  length: number;
  out: number;
}
const facesOf = (w: number, d: number): Face[] => [
  { nx: 0, nz: 1, tx: 1, tz: 0, length: w, out: d / 2 },
  { nx: 1, nz: 0, tx: 0, tz: -1, length: d, out: w / 2 },
  { nx: 0, nz: -1, tx: -1, tz: 0, length: w, out: d / 2 },
  { nx: -1, nz: 0, tx: 0, tz: 1, length: d, out: w / 2 },
];

class Architect {
  private facades = new Map<FacadeKind, MeshBuilder>();
  private membrane = new MeshBuilder({ grow: true });
  private tiles = new MeshBuilder({ grow: true });
  private details = new MeshBuilder({ grow: true, surface: true });
  private b!: BuildingInstance;
  private rng!: Rng;
  private wall!: Rgb;
  private roof!: Rgb;
  private detail = 2;
  private floorHeight: number;

  constructor(private options: ArchitectureOptions) {
    this.floorHeight = options.style.floorHeight;
  }

  /* ---------------- shared pieces ---------------- */

  private facade(kind: FacadeKind): MeshBuilder {
    let mesh = this.facades.get(kind);
    if (!mesh) this.facades.set(kind, (mesh = new MeshBuilder({ grow: true })));
    mesh.grow = this.details.grow;
    return mesh.frame(this.b.x, this.b.y, this.b.z, this.b.ring ? 0 : this.b.rotation);
  }

  /** A stretch of wall with whole window bays and whole storeys. */
  private wallFace(
    kind: FacadeKind,
    left: Vec3,
    right: Vec3,
    y0: number,
    y1: number,
    tone = this.wall,
  ) {
    const length = Math.hypot(right[0] - left[0], right[2] - left[2]);
    const bays = Math.max(1, Math.round(length / BAY_WIDTH));
    const floors = Math.max(1, Math.round((y1 - y0) / this.floorHeight));
    const u = Math.floor(this.rng() * FACADE_BAYS) / FACADE_BAYS;
    const v = Math.floor(this.rng() * FACADE_FLOORS) / FACADE_FLOORS;
    this.facade(kind).quad(
      [left[0], y0, left[2]],
      [right[0], y0, right[2]],
      [right[0], y1, right[2]],
      [left[0], y1, left[2]],
      tone,
      [u, v, u + bays / FACADE_BAYS, v + floors / FACADE_FLOORS],
    );
  }

  private walls(
    kind: FacadeKind,
    w: number,
    d: number,
    y0: number,
    y1: number,
    tone = this.wall,
    x = 0,
    z = 0,
  ) {
    const [a, b, c, e]: Vec3[] = [
      [x - w / 2, 0, z + d / 2],
      [x + w / 2, 0, z + d / 2],
      [x + w / 2, 0, z - d / 2],
      [x - w / 2, 0, z - d / 2],
    ];
    this.wallFace(kind, a, b, y0, y1, tone);
    this.wallFace(kind, b, c, y0, y1, tone);
    this.wallFace(kind, c, e, y0, y1, tone);
    this.wallFace(kind, e, a, y0, y1, tone);
  }

  /** Rectangular band around a volume: parapets, slab edges, plinths. */
  private band(
    w: number,
    d: number,
    y: number,
    h: number,
    thickness: number,
    color: Rgb,
    inside = true,
    x = 0,
    z = 0,
  ) {
    const t = thickness;
    const m = this.details;
    const sides = (front: string, back: string) => `${front}+y-y${inside ? back : ''}`;
    m.box(x, y, z + d / 2 - t / 2, w, h, t, color, sides('+z+x-x', '-z'));
    m.box(x, y, z - d / 2 + t / 2, w, h, t, color, sides('-z+x-x', '+z'));
    m.box(x + w / 2 - t / 2, y, z, t, h, d - 2 * t, color, sides('+x', '-x'));
    m.box(x - w / 2 + t / 2, y, z, t, h, d - 2 * t, color, sides('-x', '+x'));
  }

  /** A box set against a face: `along` it, standing `out` from it. */
  private onFace(
    f: Face,
    along: number,
    out: number,
    y: number,
    w: number,
    h: number,
    d: number,
    color: Rgb,
    sides?: string,
  ) {
    const x = f.tx * along + f.nx * (f.out + out + d / 2);
    const z = f.tz * along + f.nz * (f.out + out + d / 2);
    this.details.box(x, y, z, f.nz ? w : d, h, f.nz ? d : w, color, sides);
  }

  private flatRoof(w: number, d: number, y: number, x = 0, z = 0) {
    const k = 1 / SURFACE_METERS.membrane;
    const [u, v] = [this.rng(), this.rng()];
    this.membrane.quad(
      [x - w / 2, y, z + d / 2],
      [x + w / 2, y, z + d / 2],
      [x + w / 2, y, z - d / 2],
      [x - w / 2, y, z - d / 2],
      this.roof,
      [u, v, u + w * k, v + d * k],
      [0, 1, 0],
    );
  }

  /** Rooftop plant: air handlers, ducts, stair head, tanks, vents. */
  private plant(
    w: number,
    d: number,
    y: number,
    floors: number,
    x = 0,
    z = 0,
    room?: (px: number, pz: number) => boolean,
  ) {
    const { details: m, rng } = this;
    const fits = (px: number, pz: number, r: number) =>
      Math.abs(px) + r < w / 2 - 0.7 &&
      Math.abs(pz) + r < d / 2 - 0.7 &&
      (!room ||
        (room(px - r, pz - r) &&
          room(px + r, pz + r) &&
          room(px + r, pz - r) &&
          room(px - r, pz + r)));
    const taken: [number, number, number][] = [];
    const spot = (r: number): [number, number] | null => {
      for (let k = 0; k < 7; k++) {
        const px = (rng() - 0.5) * (w - 2 * r - 1.4);
        const pz = (rng() - 0.5) * (d - 2 * r - 1.4);
        if (!fits(px, pz, r) || taken.some(([a, b, q]) => Math.hypot(a - px, b - pz) < q + r))
          continue;
        taken.push([px, pz, r]);
        return [px + x, pz + z];
      }
      return null;
    };

    if (floors > 2 && Math.min(w, d) > 7) {
      const at = spot(2.1);
      if (at) {
        const [hx, hz] = at;
        const h = floors > 9 ? 3.6 : 2.6;
        m.material(0.88);
        m.box(hx, y, hz, 2.9, h, 3.6, mix(this.wall, CONCRETE, 0.35));
        m.box(hx, y + h, hz, 3.2, 0.16, 3.9, scale(CONCRETE, 0.9));
        m.material(0.5, 0.4);
        m.box(hx, y, hz + 1.82, 0.95, 2.05, 0.06, DARK_METAL, '+z+y+x-x');
      }
    }
    const units = Math.min(this.detail === 2 ? 5 : 2, Math.floor((w * d) / 55));
    let previous: [number, number] | null = null;
    for (let i = 0; i < units; i++) {
      const at = spot(1.3);
      if (!at) break;
      const [ux, uz] = at;
      const long = 1.7 + rng() * 0.6;
      m.material(0.42, 0.55);
      m.box(ux, y, uz, long - 0.3, 0.2, 1.1, DARK_METAL, '+x-x+z-z');
      m.box(ux, y + 0.2, uz, long, 1.15, 1.35, METAL);
      m.material(0.7, 0.2);
      for (const side of [1, -1])
        for (let k = 0; k < 4; k++)
          m.box(
            ux,
            y + 0.36 + k * 0.22,
            uz + side * 0.68,
            long - 0.35,
            0.11,
            0.03,
            VOID,
            side > 0 ? '+z' : '-z',
          );
      m.material(0.45, 0.5);
      m.cylinder(ux, y + 1.35, uz, 0.5, 0.5, 0.13, DARK_METAL, 10, false);
      m.material(0.8);
      m.disc(ux, y + 1.4, uz, 0.48, VOID);
      if (previous && this.detail === 2 && rng() < 0.7) {
        // An elbowed duct joins neighbors.
        const [px, pz] = previous;
        m.material(0.36, 0.7);
        m.box((ux + px) / 2, y + 0.4, pz, Math.abs(ux - px) + 0.5, 0.45, 0.5, METAL);
        m.box(ux, y + 0.4, (uz + pz) / 2, 0.5, 0.45, Math.abs(uz - pz), METAL);
      }
      previous = at;
    }
    if (this.detail === 2 && floors <= 12 && rng() < 0.55) {
      const at = spot(1.2);
      if (at) {
        m.material(0.6);
        for (const [sx, sz] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ])
          m.box(at[0] + sx * 0.6, y, at[1] + sz * 0.6, 0.12, 0.9, 0.12, DARK_METAL, '+x-x+z-z');
        m.box(at[0], y + 0.9, at[1], 1.7, 0.1, 1.7, DARK_METAL);
        m.material(0.5, rng() < 0.5 ? 0.6 : 0);
        const color = rng() < 0.5 ? METAL : rgb('#33383a');
        m.cylinder(at[0], y + 1, at[1], 0.85, 0.85, 1.5, color, 12, false);
        m.cylinder(at[0], y + 2.5, at[1], 0.87, 0.2, 0.32, color, 12);
      }
    }
    if (this.detail === 2 && floors <= 9 && w * d > 90 && rng() < 0.3) {
      const at = spot(2.4);
      if (at) {
        m.material(0.14, 0.5);
        const panel = rgb('#17243a');
        for (let row = -1; row <= 1; row++) {
          const pz = at[1] + row * 1.5;
          m.quad(
            [at[0] - 2.1, y + 0.3, pz + 0.55],
            [at[0] + 2.1, y + 0.3, pz + 0.55],
            [at[0] + 2.1, y + 0.85, pz - 0.5],
            [at[0] - 2.1, y + 0.85, pz - 0.5],
            panel,
          );
        }
      }
    }
    for (let i = 0; i < (this.detail === 2 ? 3 : 0); i++) {
      const at = spot(0.4);
      if (!at) break;
      m.material(0.45, 0.5);
      m.cylinder(at[0], y, at[1], 0.14, 0.14, 0.7 + rng() * 0.5, METAL, 6, false);
      m.cylinder(at[0], y + 0.9, at[1], 0.24, 0.05, 0.16, METAL, 6);
    }
  }

  private mast(y: number, h: number, x = 0, z = 0) {
    const m = this.details;
    m.material(0.4, 0.7);
    m.cylinder(x, y, z, 0.22, 0.05, h, METAL, 6);
    for (const k of [0.45, 0.62, 0.78])
      m.box(x, y + h * k, z, 1.5 * (1 - k) + 0.4, 0.05, 0.05, METAL);
    // Aircraft warning light.
    m.material(0.5, 0, 5);
    m.box(x, y + h, z, 0.28, 0.28, 0.28, rgb('#ff3b28'));
  }

  private entrance(f: Face, wide: boolean) {
    const m = this.details;
    if (wide) {
      m.material(0.4, 0.5);
      this.onFace(f, 0, 0, 0, 3.4, 3, 0.14, DARK_METAL);
      m.material(0.08, 0.3, 0.75);
      for (const s of [-0.8, 0.8])
        this.onFace(f, s, 0.13, 0.12, 1.42, 2.6, 0.03, mix(GLASS, WARM, 0.4));
      m.material(0.55, 0.2);
      this.onFace(f, 0, 0, 3.05, 4.4, 0.18, 1.7, mix(this.wall, WHITE, 0.25));
      m.material(0.9);
      this.onFace(f, 0, 0, -0.1, 4.2, 0.22, 1.5, CONCRETE);
      return;
    }
    m.material(0.7);
    this.onFace(f, 0, 0, 0, 1.45, 2.4, 0.1, scale(WHITE, 0.72));
    m.material(0.55);
    this.onFace(
      f,
      0,
      0.08,
      0.1,
      1.1,
      2.15,
      0.05,
      rgb(['#5b3a28', '#2f4238', '#3a3f47', '#6d2f26'][this.b.colorIndex % 4]),
    );
    m.material(0.85);
    this.onFace(f, 0, 0, 2.5, 1.9, 0.12, 0.75, mix(this.wall, WHITE, 0.2));
    this.onFace(f, 0, 0, -0.1, 1.8, 0.2, 0.9, CONCRETE);
    // Porch light.
    m.material(0.4, 0, 3);
    this.onFace(f, 0.95, 0.02, 2, 0.14, 0.2, 0.14, WARM);
  }

  /** Slab, solid or glazed guard, and handrail. */
  private balcony(f: Face, along: number, y: number, w: number, glazed: boolean) {
    const m = this.details;
    m.material(0.85);
    this.onFace(f, along, 0, y - 0.1, w, 0.16, 1.25, mix(this.wall, WHITE, 0.3));
    if (glazed) m.material(0.12, 0.35);
    else m.material(0.8);
    const guard = glazed ? rgb('#93a4ab') : mix(this.wall, WHITE, 0.12);
    this.onFace(f, along, 1.18, y + 0.06, w, 0.88, 0.05, guard);
    for (const s of [-1, 1])
      this.onFace(f, along + (s * (w - 0.05)) / 2, 0, y + 0.06, 0.05, 0.88, 1.2, guard);
    m.material(0.4, 0.6);
    this.onFace(f, along, 1.16, y + 0.94, w + 0.04, 0.06, 0.09, DARK_METAL);
  }

  /** Walls below the ground floor, down to the lowest ground on the lot. */
  private foundation(w: number, d: number) {
    const drop = Math.max(0.6, this.b.y - (this.b.footing ?? this.b.y) + 0.6);
    this.details.material(0.95);
    this.details.box(0, -drop, 0, w + 0.16, drop + 0.35, d + 0.16, FOUNDATION, '+x-x+y+z-z');
  }

  /* ---------------- styles ---------------- */

  private contemporary() {
    const { b, rng, details: m, options } = this;
    const dark = options.styleId === 'cyberpunk';
    const floors = Math.max(1, Math.round(b.h / this.floorHeight));
    const roll = rng();
    let kind: FacadeKind = dark
      ? roll < 0.55
        ? 'panel'
        : 'curtain'
      : floors >= 14
        ? roll < 0.6
          ? 'curtain'
          : 'ribbon'
        : floors >= 6
          ? roll < 0.42
            ? 'punched'
            : roll < 0.78
              ? 'ribbon'
              : 'curtain'
          : roll < 0.72
            ? 'punched'
            : 'ribbon';
    // Some of the older, lower blocks are brick.
    if (kind === 'punched' && !options.override && rng() < 0.34) {
      kind = 'brick';
      this.wall = rgb(BRICKS[Math.floor(rng() * BRICKS.length)]);
    }
    this.foundation(b.w, b.d);

    // Tall buildings step back: a podium that meets the street, a slimmer
    // tower, and on the tallest a second setback near the top.
    const stepped = floors >= 9 && Math.min(b.w, b.d) > 9;
    const volumes: { w: number; d: number; y0: number; y1: number; kind: FacadeKind }[] = [];
    if (stepped) {
      const podium = (2 + Math.floor(rng() * 2)) * this.floorHeight;
      const inset = 0.78 + rng() * 0.1;
      const [tw, td] = [b.w * inset, b.d * inset];
      volumes.push({ w: b.w, d: b.d, y0: 0, y1: podium, kind: dark ? 'panel' : 'ribbon' });
      if (floors >= 18 && rng() < 0.6) {
        const shoulder = Math.round(floors * (0.62 + rng() * 0.16)) * this.floorHeight;
        volumes.push({ w: tw, d: td, y0: podium, y1: shoulder, kind });
        volumes.push({ w: tw * 0.76, d: td * 0.76, y0: shoulder, y1: b.h, kind });
      } else volumes.push({ w: tw, d: td, y0: podium, y1: b.h, kind });
    } else volumes.push({ w: b.w, d: b.d, y0: 0, y1: b.h, kind });

    volumes.forEach((v, vi) => {
      const last = vi === volumes.length - 1;
      const glassy = v.kind === 'curtain';
      const crown = glassy && last ? 2.6 : 1.05;
      const trim = glassy ? mix(this.wall, METAL, 0.6) : mix(this.wall, WHITE, 0.18);
      this.walls(v.kind, v.w, v.d, v.y0, v.y1);
      // The wall carries on past the roof as a parapet with a coping.
      m.material(glassy ? 0.35 : 0.82, glassy ? 0.5 : 0);
      this.band(v.w, v.d, v.y1, crown, 0.24, trim);
      m.material(0.5, 0.4);
      this.band(v.w + 0.12, v.d + 0.12, v.y1 + crown, 0.09, 0.4, scale(trim, 0.85));
      this.flatRoof(v.w - 0.3, v.d - 0.3, v.y1 + 0.03);

      const storeys = Math.round((v.y1 - v.y0) / this.floorHeight);
      const faces = facesOf(v.w, v.d);
      if (this.detail === 2) {
        if (glassy || v.kind === 'panel') {
          m.material(0.3, 0.75);
          for (const f of faces) {
            const bays = Math.max(1, Math.round(f.length / BAY_WIDTH));
            for (let i = 0; i <= bays; i += v.kind === 'panel' ? 2 : 1)
              this.onFace(
                f,
                -f.length / 2 + (i * f.length) / bays,
                -0.02,
                v.y0,
                0.11,
                v.y1 - v.y0 + (glassy ? crown : 0),
                0.24,
                trim,
                f.nz ? (f.nz > 0 ? '+z+x-x' : '-z+x-x') : f.nx > 0 ? '+x+z-z' : '-x+z-z',
              );
          }
        } else if (v.kind === 'ribbon' && storeys <= 30) {
          m.material(0.82);
          for (let k = 1; k <= storeys; k++)
            this.band(
              v.w + 0.34,
              v.d + 0.34,
              v.y0 + k * this.floorHeight - 0.18,
              0.2,
              0.22,
              mix(this.wall, WHITE, 0.3),
              false,
            );
        } else if ((v.kind === 'punched' || v.kind === 'brick') && storeys >= 2) {
          m.material(0.85);
          this.band(
            v.w + 0.2,
            v.d + 0.2,
            v.y1 - 0.12,
            0.3,
            0.2,
            mix(this.wall, WHITE, 0.35),
            false,
          );
          const glazed = rng() < 0.5;
          const parity = rng() < 0.5 ? 0 : 1;
          const pair = rng() < 0.5 ? [faces[0], faces[2]] : [faces[1], faces[3]];
          for (const f of storeys <= 16 ? pair : []) {
            const bays = Math.max(1, Math.round(f.length / BAY_WIDTH));
            const pitch = f.length / bays;
            for (let i = 0; i < bays; i++)
              if (bays < 3 || i % 2 === parity)
                for (let k = 1; k < storeys; k++)
                  this.balcony(
                    f,
                    -f.length / 2 + (i + 0.5) * pitch,
                    v.y0 + k * this.floorHeight,
                    Math.min(2.7, pitch - 0.3),
                    glazed,
                  );
          }
          // Air conditioners hang under some of the windows.
          m.material(0.5, 0.2);
          for (const f of faces) {
            if (pair.includes(f)) continue;
            const bays = Math.max(1, Math.round(f.length / BAY_WIDTH));
            for (let k = 0; k < Math.min(5, storeys); k++) {
              const i = Math.floor(rng() * bays);
              const floor = Math.floor(rng() * storeys);
              this.onFace(
                f,
                -f.length / 2 + ((i + 0.5) * f.length) / bays + 0.35,
                0,
                v.y0 + floor * this.floorHeight + 0.1,
                0.82,
                0.55,
                0.32,
                rgb('#d5d6d2'),
              );
            }
          }
        }
      }
      if (this.detail > 0 && Math.min(v.w, v.d) > 4.5 && last)
        this.plant(v.w, v.d, v.y1 + 0.03, floors);
      if (last && floors > 24) this.mast(v.y1, 7 + rng() * 8, v.w * 0.18, -v.d * 0.16);
    });

    const front = facesOf(b.w, b.d)[0];
    if (this.detail > 0) this.entrance(front, floors > 3);
    if (dark && this.detail === 2) {
      // Light strips and signs, in the style's own window color.
      const neon = rgb(options.style.windowColor);
      const top = volumes[volumes.length - 1];
      m.material(0.4, 0, 1.5);
      for (const [sx, sz] of [
        [-1, 1],
        [1, 1],
        [1, -1],
        [-1, -1],
      ])
        if (rng() < 0.4)
          m.box(
            (sx * top.w) / 2,
            top.y0 + 1,
            (sz * top.d) / 2,
            0.16,
            top.y1 - top.y0 - 1,
            0.16,
            neon,
          );
      if (rng() < 0.6) {
        const f = facesOf(volumes[0].w, volumes[0].d)[Math.floor(rng() * 4)];
        const h = 3 + rng() * 7;
        const y = 4 + rng() * Math.max(1, volumes[0].y1 - h);
        m.material(0.5, 0.4);
        this.onFace(f, f.length * 0.3, 0, y - 0.2, 0.3, h + 0.4, 1.5, DARK_METAL);
        m.material(0.4, 0, 1.3);
        const tint = rgb(
          ['#ff5a48', '#ffb648', '#e9f3ff', options.style.windowColor][Math.floor(rng() * 4)],
        );
        for (let k = 0; k < 5; k++)
          this.onFace(f, f.length * 0.3, 0.2, y + (k * h) / 5 + 0.15, 0.36, h / 5 - 0.3, 1.1, tint);
      }
    }
  }

  private industrial() {
    const { b, rng, details: m } = this;
    const floors = Math.max(1, Math.round(b.h / this.floorHeight));
    const kind: FacadeKind = floors <= 3 ? 'factory' : 'brick';
    this.foundation(b.w, b.d);
    this.walls(kind, b.w, b.d, 0, b.h);
    m.material(0.85);
    this.band(b.w + 0.24, b.d + 0.24, b.h - 0.1, 0.5, 0.3, mix(this.wall, CONCRETE, 0.5));
    if (this.detail > 0 && floors <= 3 && b.w > 11 && b.d > 9) {
      // Sawtooth roof: glazing faces north, metal slopes south.
      const teeth = Math.max(2, Math.round(b.d / 5));
      const run = (b.d - 0.6) / teeth;
      const hw = b.w / 2 - 0.3;
      const rise = 2.1;
      for (let i = 0; i < teeth; i++) {
        const z0 = -b.d / 2 + 0.3 + i * run;
        const z1 = z0 + run;
        m.material(0.12, 0.35, 0.5);
        m.quad(
          [hw, b.h + 0.1, z0],
          [-hw, b.h + 0.1, z0],
          [-hw, b.h + rise, z0],
          [hw, b.h + rise, z0],
          mix(GLASS, WARM, 0.15),
        );
        m.material(0.45, 0.4);
        for (let k = 0; k <= 6; k++)
          m.box(
            -hw + (k / 6) * hw * 2,
            b.h + 0.1,
            z0 - 0.02,
            0.09,
            rise - 0.1,
            0.08,
            DARK_METAL,
            '-z+x-x',
          );
        m.material(0.55, 0.45);
        m.quad(
          [-hw, b.h + 0.1, z1],
          [hw, b.h + 0.1, z1],
          [hw, b.h + rise, z0],
          [-hw, b.h + rise, z0],
          this.roof,
        );
        m.material(0.9);
        for (const s of [-1, 1])
          m.facing(
            [s * hw, b.h, z1],
            [s * hw, b.h, z0],
            [s * hw, b.h + rise, z0],
            [s * hw, b.h + rise, z0],
            [s, 0, 0],
            this.wall,
          );
      }
    } else {
      this.flatRoof(b.w - 0.3, b.d - 0.3, b.h + 0.04);
      if (this.detail > 0) this.plant(b.w, b.d, b.h + 0.04, floors);
    }
    if (this.detail === 2) {
      const front = facesOf(b.w, b.d)[0];
      const doors = Math.max(1, Math.floor(b.w / 7));
      for (let i = 0; i < doors; i++) {
        const along = -b.w / 2 + ((i + 0.5) * b.w) / doors;
        m.material(0.5, 0.45);
        this.onFace(front, along, 0, 0, 3.6, 3.5, 0.1, DARK_METAL);
        for (let k = 0; k < 9; k++)
          this.onFace(front, along, 0.1, 0.1 + k * 0.36, 3.2, 0.3, 0.04, scale(METAL, 0.8));
      }
      if (rng() < 0.28) {
        const [x, z] = [b.w * 0.34, -b.d * 0.34];
        const h = b.h + 8 + rng() * 10;
        m.material(0.9);
        m.cylinder(x, 0, z, 1.15, 0.72, h, rgb('#8d5344'), 14, false);
        m.cylinder(x, h - 0.7, z, 0.9, 0.9, 0.5, CONCRETE, 14, false);
        m.disc(x, h - 0.4, z, 0.7, VOID, 14);
      }
    }
  }

  /** Two slopes over the long axis, with overhanging eaves and boarded gables. */
  private gable(kind: FacadeKind, w: number, d: number, y: number, pitch: number) {
    const m = this.details;
    const alongX = w >= d;
    const length = alongX ? w : d;
    const span = alongX ? d : w;
    const h = span * pitch;
    const at = (l: number, s: number, py: number): Vec3 => (alongX ? [l, py, s] : [s, py, l]);
    const over = 0.55;
    const drop = over * (h / (span / 2));
    const L = length / 2 + 0.45;
    const S = span / 2 + over;
    const slope = Math.hypot(S, h + drop);
    const k = 1 / SURFACE_METERS.tiles;
    const wood = mix(this.wall, rgb('#4a3527'), 0.75);
    for (const s of [-1, 1]) {
      const out = at(0, s, 0.7);
      const [e0, e1] = [at(-L, s * S, y - drop + 0.16), at(L, s * S, y - drop + 0.16)];
      const [r0, r1] = [at(-L, 0, y + h + 0.16), at(L, 0, y + h + 0.16)];
      this.tiles.facing(e0, e1, r1, r0, out, this.roof, [0, 0, 2 * L * k, slope * k]);
      m.material(0.85);
      const under = (p: Vec3): Vec3 => [p[0], p[1] - 0.2, p[2]];
      m.facing(under(e0), under(e1), under(r1), under(r0), [-out[0], -1, -out[2]], wood);
      m.facing(under(e0), under(e1), e1, e0, out, wood); // fascia
      for (const l of [-1, 1]) {
        const [e, r] = l < 0 ? [e0, r0] : [e1, r1];
        m.facing(under(e), under(r), r, e, at(l, 0, 0), wood); // barge boards
      }
    }
    // Gable walls continue the facade below them.
    for (const l of [-1, 1]) {
      const mesh = this.facade(kind);
      const [a, b, c] = [
        at((l * length) / 2, -span / 2, y),
        at((l * length) / 2, span / 2, y),
        at((l * length) / 2, 0, y + h),
      ];
      const n = at(l, 0, 0);
      const bays = Math.max(1, Math.round(span / BAY_WIDTH)) / FACADE_BAYS;
      const i = mesh.vertex(a, n, 0, 0, this.wall);
      mesh.vertex(b, n, bays, 0, this.wall);
      mesh.vertex(c, n, bays / 2, h / this.floorHeight / FACADE_FLOORS, this.wall);
      const flip = l > 0 === alongX;
      mesh.triangle(i, flip ? i + 2 : i + 1, flip ? i + 1 : i + 2);
    }
    m.material(0.8);
    const ridge = at(0, 0, y + h + 0.1);
    m.box(
      ridge[0],
      ridge[1],
      ridge[2],
      alongX ? 2 * L : 0.34,
      0.16,
      alongX ? 0.34 : 2 * L,
      scale(this.roof, 0.8),
    );
    return h;
  }

  private cottage(kind: FacadeKind, chimneyColor: string) {
    const { b, rng, details: m } = this;
    this.foundation(b.w, b.d);
    this.walls(kind, b.w, b.d, 0, b.h);
    const h = this.gable(kind, b.w, b.d, b.h, 0.42 + rng() * 0.12);
    if (this.detail > 0) {
      const alongX = b.w >= b.d;
      const [cx, cz] = alongX ? [b.w * 0.27, -b.d * 0.13] : [-b.w * 0.13, b.d * 0.27];
      m.material(0.92);
      m.box(cx, b.h + h * 0.4, cz, 0.85, h * 0.6 + 1.1, 0.7, rgb(chimneyColor));
      m.box(cx, b.h + h + 1.1, cz, 1.05, 0.16, 0.9, CONCRETE);
      m.cylinder(cx, b.h + h + 1.26, cz, 0.16, 0.13, 0.4, rgb('#8a4f38'), 7);
      this.entrance(facesOf(b.w, b.d)[0], false);
    }
    if (this.detail === 2 && Math.max(b.w, b.d) > 8.5) {
      // Dormers break up the slope that faces the street side.
      const alongX = b.w >= b.d;
      const span = (alongX ? b.d : b.w) / 2;
      const base = b.h + h * 0.22;
      const reach = span * 0.74;
      for (const l of Math.max(b.w, b.d) > 11 ? [-0.24, 0.22] : [0.05]) {
        const along = l * Math.max(b.w, b.d);
        const at = (a: number, s: number, y: number): Vec3 =>
          alongX ? [along + a, y, s] : [s, y, along + a];
        const front: Vec3 = alongX ? [0, 0, 1] : [1, 0, 0];
        m.material(0.85);
        const pale = mix(this.wall, WHITE, 0.25);
        m.facing(
          at(-0.8, reach, base),
          at(0.8, reach, base),
          at(0.8, reach, base + 1.35),
          at(-0.8, reach, base + 1.35),
          front,
          pale,
        );
        m.material(0.1, 0.4, 0.8);
        const pane = reach + 0.03;
        m.facing(
          at(-0.5, pane, base + 0.3),
          at(0.5, pane, base + 0.3),
          at(0.5, pane, base + 1.2),
          at(-0.5, pane, base + 1.2),
          front,
          mix(GLASS, WARM, 0.3),
        );
        m.material(0.85);
        for (const s of [-1, 1])
          m.facing(
            at(s * 0.8, reach, base),
            at(s * 0.8, reach - 1.5, base),
            at(s * 0.8, reach - 1.5, base + 1.35),
            at(s * 0.8, reach, base + 1.35),
            alongX ? [s, 0, 0] : [0, 0, s],
            pale,
          );
        for (const s of [-1, 1])
          this.tiles.facing(
            at(s * 1.05, reach + 0.25, base + 1.22),
            at(s * 1.05, reach - 1.9, base + 1.22),
            at(0, reach - 1.9, base + 2.1),
            at(0, reach + 0.25, base + 2.1),
            alongX ? [s, 1, 0] : [0, 1, s],
            this.roof,
            [0, 0, 0.7, 0.45],
          );
        m.facing(
          at(-0.9, reach, base + 1.35),
          at(0.9, reach, base + 1.35),
          at(0, reach, base + 2.05),
          at(0, reach, base + 2.05),
          front,
          pale,
        );
      }
    }
  }

  private castle() {
    const { b, details: m } = this;
    const tower = b.w < 10;
    this.foundation(b.w, b.d);
    this.walls('stone', b.w, b.d, 0, b.h);
    m.material(0.94);
    const stone = mix(this.wall, CONCRETE, 0.3);
    this.band(b.w + 0.9, b.d + 0.9, b.h - 0.7, 0.9, 0.85, stone);
    if (tower) {
      this.hip(b.w + 0.7, b.d + 0.7, b.h + 0.2, b.w * 1.25, 0.35, 0.08);
      return;
    }
    this.flatRoof(b.w - 0.4, b.d - 0.4, b.h + 0.05);
    for (const f of facesOf(b.w + 0.9, b.d + 0.9)) {
      const count = Math.floor(f.length / 2);
      for (let i = 0; i < count; i++)
        this.onFace(
          f,
          -f.length / 2 + ((i + 0.5) * f.length) / count,
          -0.62,
          b.h + 0.2,
          1.05,
          1.15,
          0.6,
          stone,
        );
    }
    this.entrance(facesOf(b.w, b.d)[0], false);
    this.mast(b.h, 6);
  }

  /** Four-sided roof; `flare` turns the eaves up, `ridge` keeps a level top. */
  private hip(w: number, d: number, y: number, h: number, over: number, flare: number, ridge = 0) {
    const steps = flare > 0.1 ? 5 : 2;
    const k = 1 / SURFACE_METERS.tiles;
    const [rx, rz] = w >= d ? [ridge, 0] : [0, ridge];
    const course = (t: number) => ({
      x: (w / 2 + over) * (1 - t) + (rx / 2) * t,
      z: (d / 2 + over) * (1 - t) + (rz / 2) * t,
      y:
        y +
        h * (flare ? t * (1 - flare) + flare * t * t : t) -
        (flare ? 0 : over * (h / Math.min(w, d))),
    });
    for (let i = 0; i < steps; i++) {
      const a = course(i / steps);
      const b = course((i + 1) / steps);
      const v = [(i / steps) * h * 1.6 * k, ((i + 1) / steps) * h * 1.6 * k] as const;
      for (const s of [-1, 1]) {
        this.tiles.facing(
          [-a.x, a.y, s * a.z],
          [a.x, a.y, s * a.z],
          [b.x, b.y, s * b.z],
          [-b.x, b.y, s * b.z],
          [0, 1, s],
          this.roof,
          [0, v[0], 2 * a.x * k, v[1]],
        );
        this.tiles.facing(
          [s * a.x, a.y, -a.z],
          [s * a.x, a.y, a.z],
          [s * b.x, b.y, b.z],
          [s * b.x, b.y, -b.z],
          [s, 1, 0],
          this.roof,
          [0, v[0], 2 * a.z * k, v[1]],
        );
      }
    }
    const e = course(0);
    const m = this.details;
    const wood = rgb('#4f3b2c');
    m.material(0.8);
    m.quad(
      [-e.x, e.y - 0.14, -e.z],
      [e.x, e.y - 0.14, -e.z],
      [e.x, e.y - 0.14, e.z],
      [-e.x, e.y - 0.14, e.z],
      wood,
    );
    this.band(2 * e.x, 2 * e.z, e.y - 0.16, 0.18, 0.12, wood, false);
    if (ridge && this.detail > 0) {
      m.material(0.75);
      m.box(
        0,
        y + h - 0.05,
        0,
        w >= d ? ridge + 0.6 : 0.36,
        0.34,
        w >= d ? 0.36 : ridge + 0.6,
        scale(this.roof, 0.75),
      );
    }
  }

  private pagoda() {
    const { b, details: m } = this;
    const floors = Math.max(1, Math.round(b.h / this.floorHeight));
    m.material(0.9);
    this.foundation(b.w + 0.7, b.d + 0.7);
    for (let i = 0; i < floors; i++) {
      const k = 1 - i * 0.09;
      const [w, d] = [b.w * k, b.d * k];
      const y = i * this.floorHeight;
      this.walls('screens', w, d, y, y + this.floorHeight);
      if (this.detail === 2) {
        m.material(0.72);
        for (const [sx, sz] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ])
          m.box(
            (sx * (w + 1)) / 2,
            y,
            (sz * (d + 1)) / 2,
            0.18,
            this.floorHeight,
            0.18,
            rgb('#5a4332'),
            '+x-x+z-z',
          );
        this.band(w + 1.1, d + 1.1, y + 0.02, 0.12, 0.6, rgb('#6d5240'), false);
      }
      const short = Math.min(w, d);
      if (i < floors - 1)
        this.hip(w, d, y + this.floorHeight, short * 0.2, 0.95, 0.4, Math.max(w, d) * 0.6);
      else this.hip(w, d, b.h, short * 0.4, 1.2, 0.45, Math.abs(w - d) + short * 0.22);
    }
    if (this.detail > 0) this.entrance(facesOf(b.w, b.d)[0], false);
  }

  /** A real footprint of any shape: extruded walls, capped parapet, flat roof. */
  private outline() {
    const { b, rng, details: m, options } = this;
    const area = (ring: [number, number][]) =>
      ring.reduce((sum, [ax, az], i) => {
        const [bx, bz] = ring[(i + 1) % ring.length];
        return sum + ax * bz - bx * az;
      }, 0);
    const local = (ring: [number, number][], hole: boolean) => {
      const pts = ring.map(([x, z]): [number, number] => [x - b.x, z - b.z]);
      return area(pts) > 0 === hole ? pts.reverse() : pts;
    };
    const outer = local(b.ring!, false);
    const holes = (b.holes ?? []).map((h) => local(h, true));
    const base = b.base ?? 0;
    const floors = Math.max(1, Math.round(b.h / this.floorHeight));
    const pitched = options.style.roofType !== 'flat';
    let kind: FacadeKind =
      options.styleId === 'modern'
        ? floors >= 13
          ? 'curtain'
          : rng() < 0.6
            ? 'punched'
            : 'ribbon'
        : KIND[options.styleId];
    if (kind === 'punched' && !options.override && rng() < 0.3) {
      kind = 'brick';
      this.wall = rgb(BRICKS[Math.floor(rng() * BRICKS.length)]);
    }
    const top = base + b.h;
    const crown = pitched ? 0.35 : 0.9;
    const bottom = base ? base : Math.min(-0.6, (b.footing ?? b.y) - b.y - 0.6);
    const trim = mix(this.wall, WHITE, 0.2);
    for (const ring of [outer, ...holes]) {
      const n = ring.length;
      const inner = ring.map((p, i): [number, number] => {
        const a = ring[(i + n - 1) % n];
        const c = ring[(i + 1) % n];
        const [ax, az] = unit(p[1] - a[1], a[0] - p[0]);
        const [cx, cz] = unit(c[1] - p[1], p[0] - c[0]);
        const [mx, mz] = unit(ax + cx, az + cz);
        const reach = Math.min(0.6, 0.26 / Math.max(0.35, mx * ax + mz * az));
        return [p[0] - mx * reach, p[1] - mz * reach];
      });
      for (let i = 0; i < n; i++) {
        const [ax, az] = ring[i];
        const [cx, cz] = ring[(i + 1) % n];
        const [px, pz] = inner[i];
        const [qx, qz] = inner[(i + 1) % n];
        // Seen from outside, the far end of the edge is on the left.
        this.wallFace(kind, [cx, 0, cz], [ax, 0, az], base, top);
        const nx = cz - az;
        const nz = ax - cx;
        m.material(0.85);
        if (!base)
          m.facing(
            [cx, bottom, cz],
            [ax, bottom, az],
            [ax, 0.02, az],
            [cx, 0.02, cz],
            [nx, 0, nz],
            FOUNDATION,
          );
        m.facing(
          [cx, top, cz],
          [ax, top, az],
          [ax, top + crown, az],
          [cx, top + crown, cz],
          [nx, 0, nz],
          trim,
        );
        m.facing(
          [cx, top + crown, cz],
          [ax, top + crown, az],
          [px, top + crown, pz],
          [qx, top + crown, qz],
          [0, 1, 0],
          scale(trim, 0.9),
        );
        m.facing(
          [px, top, pz],
          [qx, top, qz],
          [qx, top + crown, qz],
          [px, top + crown, pz],
          [-nx, 0, -nz],
          trim,
        );
      }
    }
    const vec = (ring: [number, number][]) => ring.map(([x, z]) => new THREE.Vector2(x, z));
    const all = [outer, ...holes].flat();
    const k = 1 / SURFACE_METERS.membrane;
    for (const y of base ? [top + 0.03, base] : [top + 0.03]) {
      const up = y > base;
      const ids = all.map(([x, z]) =>
        this.membrane.vertex([x, y, z], [0, up ? 1 : -1, 0], x * k, z * k, this.roof),
      );
      for (const [p, q, r] of THREE.ShapeUtils.triangulateShape(vec(outer), holes.map(vec))) {
        const [A, B, C] = [all[p], all[q], all[r]];
        const flip = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) > 0 !== up;
        this.membrane.triangle(ids[p], ids[flip ? r : q], ids[flip ? q : r]);
      }
    }
    if (this.detail > 0 && b.w * b.d > 60) {
      const inside = (x: number, z: number) => {
        let hit = false;
        for (const ring of [outer, ...holes])
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [ax, az] = ring[i];
            const [cx, cz] = ring[j];
            if (az > z !== cz > z && x < ((cx - ax) * (z - az)) / (cz - az) + ax) hit = !hit;
          }
        return hit;
      };
      const reach = Math.min(b.w, b.d) * 1.1;
      this.plant(reach, reach, top + 0.03, floors, 0, 0, inside);
    }
  }

  /* ---------------- */

  add(b: BuildingInstance, detail: number) {
    const { style, override, styleId, growth } = this.options;
    this.b = b;
    this.detail = detail;
    this.rng = mulberry32(hashString(`${b.x.toFixed(1)},${b.z.toFixed(1)}`));
    const walls = override?.walls ?? style.walls;
    const roofs = override?.roofs ?? style.roofs;
    this.wall = rgb(walls[b.colorIndex % walls.length], 0.94 + this.rng() * 0.12);
    this.roof = rgb(roofs[b.colorIndex % roofs.length]);
    const { delay, from } = growth?.(b) ?? { delay: 0, from: 1 };
    // Roofs and masts rise with the walls, so they count as height here.
    const grow: [number, number, number, number] = [b.y, (b.base ?? 0) + b.h + 12, delay, from];
    for (const mesh of [this.details, this.membrane, this.tiles]) {
      mesh.grow = grow;
      mesh.frame(b.x, b.y, b.z, b.ring ? 0 : b.rotation);
    }
    if (b.base) this.raised();
    else if (b.ring) this.outline();
    else if (styleId === 'industrial') this.industrial();
    else if (styleId === 'japanese') this.pagoda();
    else if (styleId === 'medieval') {
      if (b.h > 20) this.castle();
      else this.cottage('halftimber', '#8c7f70');
    } else if (styleId === 'nordic') this.cottage('boards', '#7c4a3a');
    else if (b.hasRoof) this.cottage('punched', '#8d5b4a');
    else this.contemporary();
  }

  /** A mapped part that starts above the ground. */
  private raised() {
    const { b } = this;
    if (!b.ring) {
      const c = Math.cos(b.rotation);
      const s = Math.sin(b.rotation);
      this.b = {
        ...b,
        ring: [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ].map(([sx, sz]): [number, number] => [
          b.x + (c * sx * b.w) / 2 + (s * sz * b.d) / 2,
          b.z - (s * sx * b.w) / 2 + (c * sz * b.d) / 2,
        ]),
      };
      for (const mesh of [this.details, this.membrane]) mesh.frame(b.x, b.y, b.z, 0);
    }
    this.outline();
  }

  finish(): ArchitectureMeshes {
    const built = (mesh: MeshBuilder) => (mesh.empty ? null : mesh.build());
    return {
      facades: Array.from(this.facades, ([kind, mesh]) => [kind, mesh.build()]),
      membrane: built(this.membrane),
      tiles: built(this.tiles),
      details: built(this.details),
    };
  }
}

const KIND: Record<BuildingStyle, FacadeKind> = {
  modern: 'punched',
  cyberpunk: 'panel',
  industrial: 'brick',
  medieval: 'halftimber',
  nordic: 'boards',
  japanese: 'screens',
};

const unit = (x: number, z: number): [number, number] => {
  const len = Math.hypot(x, z) || 1;
  return [x / len, z / len];
};

export function buildArchitecture(
  buildings: BuildingInstance[],
  options: ArchitectureOptions,
): ArchitectureMeshes {
  const architect = new Architect(options);
  // Detail goes where people look: the middle of the map and the skyline.
  const ranked =
    buildings.length > FULL_DETAIL
      ? [...buildings].sort(
          (a, b) => Math.hypot(a.x, a.z) - a.h * 3 - Math.hypot(b.x, b.z) + b.h * 3,
        )
      : buildings;
  ranked.forEach((b, i) => architect.add(b, i < FULL_DETAIL ? 2 : i < MEDIUM_DETAIL ? 1 : 0));
  return architect.finish();
}
