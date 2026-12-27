import * as THREE from 'three';
import type { BuildingStyleDef, MaterialOverrideDef } from '@/config/constants';
import {
  crossesItself,
  insideRings,
  offsetRing,
  shrinkRing,
  side,
  type Band,
  type Point,
} from '@/lib/polygon';
import { mulberry32, type Rng } from '@/lib/rng';
import { clamp, hashString } from '@/lib/utils';
import type { BuildingInstance, BuildingStyle, FacadeKind, RoofShape } from '@/types/world';
import { MeshBuilder, NO_EDGE, rgb, type Rgb, type Vec3 } from './mesh-builder';
import {
  BAY_WIDTH,
  FACADE_BAYS,
  FACADE_FLOORS,
  GUARDS,
  GUARD_METERS,
  SURFACE_METERS,
} from './textures';

export interface ArchitectureMeshes {
  facades: [FacadeKind, THREE.BufferGeometry][];
  /** Flat roofs. */
  membrane: THREE.BufferGeometry | null;
  /** Pitched roofs. */
  tiles: THREE.BufferGeometry | null;
  /** Everything with its own material: parapets, plant, balconies, doors. */
  details: THREE.BufferGeometry | null;
  /** Bars and glass around balconies. */
  guards: THREE.BufferGeometry | null;
}

export interface ArchitectureOptions {
  styleId: BuildingStyle;
  style: BuildingStyleDef;
  override: MaterialOverrideDef | null;
  /** Construction animation per building: delay in seconds and starting share of the height. */
  growth?: (b: BuildingInstance) => { delay: number; from: number };
}

/** What stands around a balcony. */
type Guard = 'bars' | 'glass' | 'solid';
/** The way in: glass doors under a canopy, two tall leaves in a surround, or a house door. */
type Entrance = 'lobby' | 'portal' | 'door';
/** Walls that came with glass lobbies. */
const RECENT = /^(curtain|ribbon|panel|concrete)$/;

/** The window bay a door takes, as shares of the wall's length: the middle one, or just past it. */
function doorBay(length: number): [number, number] {
  const bays = Math.max(1, Math.round(length / BAY_WIDTH));
  return [(bays >> 1) / bays, ((bays >> 1) + 1) / bays];
}
/** Middle of that bay, from the middle of the wall. */
const doorAt = (length: number) => {
  const [from, to] = doorBay(length);
  return ((from + to - 1) / 2) * length;
};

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
const FOUNDATION = rgb('#9b978d');
const GLASS = rgb('#5e6c74');
const WARM = rgb('#ffcf8f');
const TIMBER = rgb('#4f3b2c');
const AWNINGS = ['#8c3b32', '#2f5a4b', '#cdb98f', '#34495e', '#8a8983', '#b5633c'];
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
/** The wall a frame from `atWall` stands on. */
const FRONT: Face = { nx: 0, nz: 1, tx: 1, tz: 0, length: 0, out: 0 };
const rectangle = (w: number, d: number): Point[] => [
  [-w / 2, d / 2],
  [w / 2, d / 2],
  [w / 2, -d / 2],
  [-w / 2, -d / 2],
];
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
  private guards = new MeshBuilder({ grow: true });
  /** Whatever is drawn in the frame of the building at hand. Facades follow the details. */
  private framed = [this.details, this.membrane, this.tiles, this.guards];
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
    if (!mesh) this.facades.set(kind, (mesh = new MeshBuilder({ grow: true, edge: true })));
    mesh.edge = [NO_EDGE, NO_EDGE];
    return mesh.follow(this.details);
  }

  /** Draws in a frame of its own: moved to a point of the building's plan, and turned. */
  private within(x: number, z: number, turn: number, draw: () => void) {
    const { b } = this;
    const own = b.ring ? 0 : b.rotation;
    const [c, s] = [Math.cos(own), Math.sin(own)];
    const place = (px: number, pz: number, angle: number) => {
      for (const mesh of this.framed)
        mesh.frame(b.x + px * c + pz * s, b.y, b.z - px * s + pz * c, own + angle);
    };
    place(x, z, turn);
    draw();
    place(0, 0, 0);
  }

  /** Draws against the wall from `a` to `c`: x runs along it from its middle, z away from it. */
  private atWall(a: Point, c: Point, draw: (length: number) => void) {
    const turn = Math.atan2(a[1] - c[1], c[0] - a[0]);
    this.within((a[0] + c[0]) / 2, (a[1] + c[1]) / 2, turn, () =>
      draw(Math.hypot(c[0] - a[0], c[1] - a[1])),
    );
  }

  /** A stretch of wall with whole window bays and whole storeys, and a corner at each end. */
  private wallFace(
    kind: FacadeKind,
    left: Vec3,
    right: Vec3,
    y0: number,
    y1: number,
    tone = this.wall,
    corners: [boolean, boolean] = [true, true],
  ) {
    const length = Math.hypot(right[0] - left[0], right[2] - left[2]);
    if (length < 0.05) return;
    // A wall too narrow for a window shows the plain stretch between two of them.
    const narrow = length < BAY_WIDTH * 0.55;
    const bays = narrow ? length / BAY_WIDTH : Math.max(1, Math.round(length / BAY_WIDTH));
    const floors = Math.max(1, Math.round((y1 - y0) / this.floorHeight));
    // Whole tiles further along the wall looks the same, but other people live there.
    const u =
      Math.floor(this.rng() * FACADE_BAYS * 64) / FACADE_BAYS -
      (narrow ? bays / 2 / FACADE_BAYS : 0);
    const v = Math.floor(this.rng() * FACADE_FLOORS * 64) / FACADE_FLOORS;
    const [u1, v1] = [u + bays / FACADE_BAYS, v + floors / FACADE_FLOORS];
    const mesh = this.facade(kind);
    const n: Vec3 = [(left[2] - right[2]) / length, 0, (right[0] - left[0]) / length];
    const [l, r] = corners.map((c) => (c ? 0 : NO_EDGE));
    mesh.edge = [l, r + length];
    const a = mesh.vertex([left[0], y0, left[2]], n, u, v, tone);
    const d = mesh.vertex([left[0], y1, left[2]], n, u, v1, tone);
    mesh.edge = [l + length, r];
    const b = mesh.vertex([right[0], y0, right[2]], n, u1, v, tone);
    const c = mesh.vertex([right[0], y1, right[2]], n, u1, v1, tone);
    mesh.triangle(a, b, c);
    mesh.triangle(a, c, d);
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

  /** Walls along every edge from the lowest ground up, over shop fronts where there are any. */
  private shell(
    kind: FacadeKind,
    rings: Point[][],
    ground: number,
    base: number,
    top: number,
    /** Whether a wall of the outer outline has shops at street level. */
    shops: (wall: number) => boolean,
    /** The wall with the way in, which takes the place of one shop window. */
    front = 0,
  ) {
    const street = base + this.floorHeight;
    rings.forEach((ring, r) =>
      ring.forEach((a, i) => {
        const j = (i + 1) % ring.length;
        const left: Vec3 = [a[0], 0, a[1]];
        const right: Vec3 = [ring[j][0], 0, ring[j][1]];
        const corners: [boolean, boolean] = [turns(ring, i), turns(ring, j)];
        const stretch = (what: FacadeKind, y0: number, y1: number) => {
          if (y1 - y0 > 0.1) this.wallFace(what, left, right, y0, y1, this.wall, corners);
        };
        if (r || !shops(i)) return stretch(kind, ground, top);
        stretch(kind, ground, base);
        stretch(kind, street, top);
        const length = Math.hypot(right[0] - left[0], right[2] - left[2]);
        const [from, to] = i === front ? doorBay(length) : [1, 1];
        const part = (what: FacadeKind, t0: number, t1: number) => {
          const [p, q] = [t0, t1].map((t): Vec3 => [
            left[0] + (right[0] - left[0]) * t,
            0,
            left[2] + (right[2] - left[2]) * t,
          ]);
          const ends: [boolean, boolean] = [corners[0] && t0 === 0, corners[1] && t1 === 1];
          this.wallFace(what, p, q, base, street, this.wall, ends);
        };
        part('shops', 0, from);
        part('shops', to, 1);
        // Pieces too narrow for a window are plain wall.
        const pieces = Math.ceil(((to - from) * length) / (BAY_WIDTH * 0.5));
        for (let k = 0; k < pieces; k++)
          part(kind, from + ((to - from) * k) / pieces, from + ((to - from) * (k + 1)) / pieces);
      }),
    );
  }

  /**
   * A window or a glass door cut out of a facade, with its room behind it. `crop`
   * is the part of one bay to show: left, right, bottom, top. Faces +z.
   */
  private cutout(
    kind: FacadeKind,
    crop: [number, number, number, number],
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    bay = Math.floor(this.rng() * FACADE_BAYS),
    storey = Math.floor(this.rng() * FACADE_FLOORS),
  ) {
    const u = bay + Math.floor(this.rng() * 64) * FACADE_BAYS;
    this.facade(kind).quad(
      [x - w / 2, y, z],
      [x + w / 2, y, z],
      [x + w / 2, y + h, z],
      [x - w / 2, y + h, z],
      this.wall,
      [
        (u + crop[0]) / FACADE_BAYS,
        (storey + crop[2]) / FACADE_FLOORS,
        (u + crop[1]) / FACADE_BAYS,
        (storey + crop[3]) / FACADE_FLOORS,
      ],
      [0, 0, 1],
    );
  }

  /** A molding along every wall: cornices, slab edges, plinths. Its underside shows from the street. */
  private ledge(rings: Point[][], y: number, out: number, h: number, color: Rgb, under = true) {
    const m = this.details;
    for (const ring of rings) {
      const rim = offsetRing(ring, -out);
      ring.forEach((a, i) => {
        const j = (i + 1) % ring.length;
        const [c, p, q] = [ring[j], rim[i], rim[j]];
        const [y0, y1] = [y, y + h];
        m.quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], color);
        m.quad([p[0], y1, p[1]], [q[0], y1, q[1]], [c[0], y1, c[1]], [a[0], y1, a[1]], color);
        if (under)
          m.quad([a[0], y0, a[1]], [c[0], y0, c[1]], [q[0], y0, q[1]], [p[0], y0, p[1]], color);
      });
    }
  }

  /** The walls carried on past the roof, under a coping. */
  private parapet(rings: Point[][], y: number, h: number, color: Rgb) {
    const m = this.details;
    const top = y + h;
    for (const ring of rings) {
      const back = offsetRing(ring, 0.26);
      ring.forEach((a, i) => {
        const j = (i + 1) % ring.length;
        const [c, p, q] = [ring[j], back[i], back[j]];
        m.quad([a[0], y, a[1]], [c[0], y, c[1]], [c[0], top, c[1]], [a[0], top, a[1]], color);
        m.quad([q[0], y, q[1]], [p[0], y, p[1]], [p[0], top, p[1]], [q[0], top, q[1]], color);
        m.quad(
          [a[0], top, a[1]],
          [c[0], top, c[1]],
          [q[0], top, q[1]],
          [p[0], top, p[1]],
          scale(color, 0.88),
        );
      });
    }
    if (this.detail > 0) this.ledge(rings, top - 0.07, 0.07, 0.1, scale(color, 0.88));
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

  private flatRoof(w: number, d: number, y: number) {
    this.deck([rectangle(w, d)], y);
  }

  /** Level roofing over any outline. Dirt and shade gather where it meets a parapet. */
  private deck(rings: Point[][], y: number, shade = 1, color = this.roof) {
    const k = 1 / SURFACE_METERS.membrane;
    const [u, v] = [this.rng(), this.rng()];
    const corner = ([x, z]: Point, c: Rgb) =>
      this.membrane.vertex([x, y, z], [0, 1, 0], u + x * k, v + z * k, c);
    const open = rings.map((ring) => offsetRing(ring, shade));
    const soft =
      shade > 0 &&
      open.every((ring) => !crossesItself(ring)) &&
      open.slice(1).every((ring) => ring.every(([x, z]) => insideRings(x, z, [open[0]]))) &&
      shrinkRing(rings[0], shade).bands.length === 1;
    const flat = soft ? open : rings;
    if (soft)
      rings.forEach((ring, r) => {
        const rim = ring.map((p) => corner(p, scale(color, 0.4)));
        const inner = open[r].map((p) => corner(p, color));
        rim.forEach((a, i) => {
          const j = (i + 1) % rim.length;
          this.membrane.triangle(a, rim[j], inner[j]);
          this.membrane.triangle(a, inner[j], inner[i]);
        });
      });
    this.fill(flat, (p) => corner(p, color), true);
  }

  /** Covers an outline with triangles that face up or down. */
  private fill(rings: Point[][], corner: (p: Point) => number, up: boolean) {
    const all = rings.flat();
    const ids = all.map(corner);
    const [outer, ...holes] = rings.map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, z)));
    for (const [p, q, r] of THREE.ShapeUtils.triangulateShape(outer, holes)) {
      const [a, b, c] = [all[p], all[q], all[r]];
      const flip = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) > 0 !== up;
      this.membrane.triangle(ids[p], ids[flip ? r : q], ids[flip ? q : r]);
    }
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
    const { look } = this.b;
    const homely = !!look && !/^(curtain|ribbon|panel|warehouse|factory)$/.test(look.facade);
    const units = Math.min(homely ? 1 : this.detail === 2 ? 5 : 2, Math.floor((w * d) / 55));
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
    if (this.detail > 0 && (look ? !!look.tanks : floors <= 12 && rng() < 0.55)) {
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
    // Aircraft warning light. Only street lamps, headlights and windows bloom.
    m.material(0.5, 0, -5);
    m.box(x, y + h, z, 0.28, 0.28, 0.28, rgb('#ff3b28'));
  }

  /** The way in, against the wall of the current frame. */
  private entrance(kind: Entrance, x = 0) {
    const m = this.details;
    const pale = mix(this.wall, WHITE, 0.25);
    if (kind === 'lobby') {
      m.material(0.32, 0.6);
      for (const [px, w] of [
        [-1.6, 0.12],
        [1.6, 0.12],
        [0, 0.07],
      ])
        m.box(x + px, 0.06, 0.1, w, 2.74, 0.2, DARK_METAL, '+z+x-x');
      m.box(x, 2.8, 0.1, 3.32, 0.16, 0.2, DARK_METAL, '+z+x-x-y');
      // Two leaves of a shop window tile that has its mullion in the middle.
      this.cutout(
        'shops',
        [0.12, 0.88, 0.15, 0.69],
        x,
        0.06,
        0.09,
        3.1,
        2.74,
        1 + 3 * Math.floor(this.rng() * 3),
        0,
      );
      m.material(0.16, 0.85);
      for (const s of [-0.13, 0.13]) m.box(x + s, 0.85, 0.17, 0.035, 1.05, 0.035, METAL);
      m.material(0.6, 0.2);
      m.box(x, 3, 0.65, 3.7, 0.14, 1.3, mix(this.wall, CONCRETE, 0.4));
      m.material(0.4, 0, -2.2);
      m.box(x, 2.98, 0.75, 1.9, 0.02, 0.3, WARM, '-y');
      m.material(0.9);
      m.box(x, -0.12, 0.8, 4.2, 0.18, 1.6, CONCRETE, '+x-x+y+z');
      return;
    }
    const paint = rgb(['#5b3a28', '#2f4238', '#3a3f47', '#6d2f26'][this.b.colorIndex % 4]);
    // A portal is taller, has two leaves and a cornice; its surround is stone.
    const grand = kind === 'portal';
    const [half, leaf, jamb] = grand ? [0.8, 2.3, 0.22] : [0.6, 2.04, 0.14];
    const light = grand ? clamp(this.floorHeight - leaf - 0.5, 0.3, 0.7) : 0.42;
    const top = 0.06 + leaf + light + 0.04;
    const surround = grand ? mix(pale, CONCRETE, 0.2) : scale(WHITE, 0.72);
    m.material(0.7);
    for (const s of [-1, 1])
      m.box(x + s * (half + jamb / 2), 0, 0.09, jamb, top, 0.18, surround, '+z+x-x');
    m.box(x, top, 0.09, 2 * (half + jamb), grand ? 0.18 : 0.14, 0.18, surround, '+z+x-x+y-y');
    m.material(0.5);
    m.box(x, 0.06, 0.07, 2 * half, leaf, 0.06, paint, '+z');
    const panels = scale(paint, 0.72);
    for (const s of [-1, 1])
      for (const [from, to] of [
        [0.08, 0.42],
        [0.5, 0.92],
      ])
        m.box(
          x + (s * half) / 2,
          0.06 + from * leaf,
          0.09,
          half * 0.68,
          (to - from) * leaf,
          0.05,
          panels,
        );
    if (grand) m.box(x, 0.06, 0.09, 0.05, leaf, 0.05, panels, '+z+x-x');
    // A small window over the door lights the hall.
    this.cutout('punched', [0.28, 0.72, 0.3, 0.52], x, 0.1 + leaf, 0.09, 2 * half, light);
    m.material(0.2, 0.85);
    m.box(x + (grand ? 0.12 : 0.48), 1, 0.13, 0.05, 0.14, 0.07, METAL);
    m.material(0.85);
    if (grand) m.box(x, top + 0.18, 0.15, 2 * (half + jamb) + 0.16, 0.09, 0.3, surround);
    else m.box(x, top + 0.14, 0.32, 1.9, 0.1, 0.64, mix(this.wall, WHITE, 0.2));
    m.box(x, -0.12, 0.45, 2 * (half + jamb), 0.18, 0.9, CONCRETE, '+x-x+y+z');
    m.material(0.4, 0, -3);
    m.box(x + half + jamb + 0.16, 2, 0.09, 0.14, 0.2, 0.14, WARM);
  }

  /** Roller doors for deliveries, along the wall of the current frame. */
  private gates(length: number) {
    const m = this.details;
    const count = clamp(Math.floor(length / 7), 1, 6);
    for (let i = 0; i < count; i++) {
      const x = -length / 2 + ((i + 0.5) * length) / count;
      m.material(0.5, 0.45);
      m.box(x, 0, 0.05, 3.6, 3.5, 0.1, DARK_METAL, '+x-x+y+z');
      for (let k = 0; k < 9; k++)
        m.box(x, 0.1 + k * 0.36, 0.12, 3.2, 0.3, 0.04, scale(METAL, 0.8), '+y-y+z');
    }
  }

  /** Awnings over some of the shop windows along the wall of the current frame. */
  private awnings(length: number, door: number | null) {
    const m = this.details;
    const bays = Math.max(1, Math.round(length / BAY_WIDTH));
    const pitch = length / bays;
    if (pitch < 2.4) return;
    m.material(0.92);
    for (let i = 0; i < bays; i++) {
      const x = -length / 2 + (i + 0.5) * pitch;
      if (this.rng() > 0.42 || (door !== null && Math.abs(x - door) < pitch * 0.9)) continue;
      const color = rgb(AWNINGS[Math.floor(this.rng() * AWNINGS.length)]);
      const [w, top, low, out] = [pitch * 0.44, 2.44, 2.08, 1.05];
      m.quad([x - w, low, out], [x + w, low, out], [x + w, top, 0.02], [x - w, top, 0.02], color);
      m.quad(
        [x - w, top - 0.02, 0.02],
        [x + w, top - 0.02, 0.02],
        [x + w, low - 0.02, out],
        [x - w, low - 0.02, out],
        scale(color, 0.7),
      );
      m.box(x, low - 0.2, out, 2 * w, 0.2, 0.02, color, '+z-z');
    }
  }

  /** Slab, guard on three sides, and handrail. */
  private balcony(f: Face, along: number, y: number, w: number, guard: Guard, deep = 1.25) {
    const m = this.details;
    m.material(0.85);
    const slab = mix(this.wall, CONCRETE, 0.4);
    this.onFace(f, along, 0, y - 0.1, w, 0.16, deep, slab, '+x-x+y-y+z-z');
    const [foot, top] = [y + 0.06, y + 0.94];
    const out = deep - 0.06;
    if (guard === 'solid') {
      this.onFace(f, along, out, foot, w, 0.88, 0.06, this.wall);
      for (const s of [-1, 1])
        this.onFace(f, along + (s * (w - 0.06)) / 2, 0, foot, 0.06, 0.88, out, this.wall);
    } else {
      const [v0, v1] = GUARDS[guard];
      const tone = guard === 'bars' ? DARK_METAL : rgb('#a9c4bf');
      const at = (l: number, o: number, h: number): Vec3 => [
        f.tx * (along + l) + f.nx * (f.out + o),
        h,
        f.tz * (along + l) + f.nz * (f.out + o),
      ];
      for (const [l0, o0, l1, o1] of [
        [-w / 2, out, w / 2, out],
        [-w / 2, 0, -w / 2, out],
        [w / 2, out, w / 2, 0],
      ])
        this.guards.quad(
          at(l0, o0, foot),
          at(l1, o1, foot),
          at(l1, o1, top),
          at(l0, o0, top),
          tone,
          [0, v0, Math.hypot(l1 - l0, o1 - o0) / GUARD_METERS, v1],
        );
    }
    m.material(0.4, 0.6);
    this.onFace(f, along, out - 0.02, top, w + 0.04, 0.05, 0.08, DARK_METAL);
    for (const s of [-1, 1])
      this.onFace(
        f,
        along + (s * (w - 0.04)) / 2,
        0,
        top,
        0.05,
        0.05,
        out,
        DARK_METAL,
        '+y+x-x+z-z',
      );
  }

  /**
   * What stands below the ground floor, down to the lowest ground on the lot: a
   * plinth, or on a steep lot more storeys with a molding at street level.
   * Returns where the walls start.
   */
  private foundation(rings: Point[][]): number {
    const drop = Math.max(0, this.b.y - (this.b.footing ?? this.b.y));
    const sunk = drop > this.floorHeight * 0.8 ? Math.ceil(drop / this.floorHeight) : 0;
    this.details.material(0.94);
    if (sunk) this.ledge(rings, -0.14, 0.09, 0.34, FOUNDATION);
    else this.ledge(rings, -drop - 0.6, 0.08, drop + 0.95, FOUNDATION, false);
    return -sunk * this.floorHeight;
  }

  /* ---------------- styles ---------------- */

  private contemporary() {
    const { b, rng, details: m, options } = this;
    const dark = options.styleId === 'cyberpunk';
    const floors = Math.max(1, Math.round(b.h / this.floorHeight));
    const roll = rng();
    let kind = (
      dark
        ? (['panel', 'panel', 'curtain'] as const)
        : floors >= 14
          ? (['curtain', 'curtain', 'ribbon', 'concrete'] as const)
          : floors >= 6
            ? (['punched', 'punched', 'ribbon', 'concrete', 'curtain'] as const)
            : (['punched', 'punched', 'classic', 'concrete', 'ribbon'] as const)
    )[Math.floor(roll * (dark ? 3 : floors >= 14 ? 4 : 5))] as FacadeKind;
    // Some of the older, lower blocks are brick.
    if (kind === 'punched' && !options.override && rng() < 0.34) {
      kind = 'brick';
      this.wall = rgb(BRICKS[Math.floor(rng() * BRICKS.length)]);
    }
    const ground = this.foundation([rectangle(b.w, b.d)]);
    const shops = !dark && floors > 2 && rng() < 0.5;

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
      const trim = mix(this.wall, glassy ? METAL : CONCRETE, glassy ? 0.6 : 0.25);
      this.shell(v.kind, [rectangle(v.w, v.d)], vi ? v.y0 : ground, v.y0, v.y1, () => shops && !vi);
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
        } else if (storeys >= 2) {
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
          const guard: Guard = (['bars', 'glass', 'solid'] as const)[Math.floor(rng() * 3)];
          const parity = rng() < 0.5 ? 0 : 1;
          const pair = rng() < 0.5 ? [faces[0], faces[2]] : [faces[1], faces[3]];
          for (const f of storeys <= 16 && v.kind !== 'classic' ? pair : []) {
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
                    guard,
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

    const lobby = floors > 3 && RECENT.test(volumes[0].kind) ? 'lobby' : 'portal';
    this.groundFloor(rectangle(b.w, b.d), 0, floors > 3 ? lobby : 'door', () => shops);
    if (dark && this.detail === 2) {
      // Light strips and signs, in the style's own window color.
      const neon = rgb(
        [options.style.windowColor, options.style.windowColor, '#ff5fae', '#9a7bff', '#ffb648'][
          Math.floor(rng() * 5)
        ],
      );
      const top = volumes[volumes.length - 1];
      m.material(0.4, 0, -1.8);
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
        m.material(0.4, 0, -1.6);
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
    this.walls(kind, b.w, b.d, this.foundation([rectangle(b.w, b.d)]), b.h);
    m.material(0.85);
    this.band(b.w + 0.24, b.d + 0.24, b.h - 0.1, 0.5, 0.3, mix(this.wall, CONCRETE, 0.5));
    if (this.detail > 0 && floors <= 3 && b.w > 11 && b.d > 9) this.sawtooth(b.w, b.d, b.h);
    else {
      this.flatRoof(b.w - 0.3, b.d - 0.3, b.h + 0.04);
      if (this.detail > 0) this.plant(b.w, b.d, b.h + 0.04, floors);
    }
    if (this.detail === 2) {
      this.within(0, b.d / 2, 0, () => this.gates(b.w));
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

  /** Rows of north-facing glass, each under a metal slope to the south. */
  private sawtooth(w: number, d: number, y: number) {
    const m = this.details;
    const teeth = Math.max(2, Math.round(d / 5));
    const run = (d - 0.6) / teeth;
    const hw = w / 2 - 0.3;
    const rise = 2.1;
    for (let i = 0; i < teeth; i++) {
      const z0 = -d / 2 + 0.3 + i * run;
      const z1 = z0 + run;
      m.material(0.12, 0.35, 0.5);
      m.quad(
        [hw, y + 0.1, z0],
        [-hw, y + 0.1, z0],
        [-hw, y + rise, z0],
        [hw, y + rise, z0],
        mix(GLASS, WARM, 0.15),
      );
      m.material(0.45, 0.4);
      for (let k = 0; k <= 6; k++)
        m.box(-hw + (k / 3) * hw, y + 0.1, z0 - 0.02, 0.09, rise - 0.1, 0.08, DARK_METAL, '-z+x-x');
      m.material(0.55, 0.45);
      m.quad(
        [-hw, y + 0.1, z1],
        [hw, y + 0.1, z1],
        [hw, y + rise, z0],
        [-hw, y + rise, z0],
        this.roof,
      );
      m.material(0.9);
      for (const s of [-1, 1])
        m.facing(
          [s * hw, y, z1],
          [s * hw, y, z0],
          [s * hw, y + rise, z0],
          [s * hw, y + rise, z0],
          [s, 0, 0],
          this.wall,
        );
    }
  }

  /** Two slopes under a ridge, with overhanging eaves and boarded gables. */
  private gable(
    kind: FacadeKind,
    w: number,
    d: number,
    y: number,
    h: number,
    alongX = w >= d,
    sheet = false,
  ) {
    const m = this.details;
    const length = alongX ? w : d;
    const span = alongX ? d : w;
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
      m.material(0.48, 0.5);
      (sheet ? m : this.tiles).facing(e0, e1, r1, r0, out, this.roof, [0, 0, 2 * L * k, slope * k]);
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
  }

  /** A window in the roof under a small gable of its own. Faces +z in the current frame. */
  private dormer(x: number, y: number, z: number) {
    const m = this.details;
    const pale = mix(this.wall, WHITE, 0.25);
    m.material(0.85);
    m.box(x, y, z - 0.75, 1.6, 1.35, 1.5, pale, '+z+x-x');
    m.triangleUp([x - 0.9, y + 1.35, z], [x + 0.9, y + 1.35, z], [x, y + 2.05, z], pale);
    this.cutout('boards', [0.29, 0.71, 0.21, 0.81], x, y + 0.18, z + 0.03, 1.02, 1.1);
    for (const s of [-1, 1])
      this.tiles.facing(
        [x + s * 1.05, y + 1.22, z + 0.25],
        [x + s * 1.05, y + 1.22, z - 1.9],
        [x, y + 2.1, z - 1.9],
        [x, y + 2.1, z + 0.25],
        [s, 1, 0],
        this.roof,
        [0, 0, 0.7, 0.45],
      );
  }

  private chimney(x: number, y: number, z: number, h: number, color: Rgb) {
    const m = this.details;
    m.material(0.92);
    m.box(x, y, z, 0.85, h, 0.7, color, '+x-x+z-z');
    m.box(x, y + h, z, 1.05, 0.16, 0.9, CONCRETE);
    for (const s of [-0.2, 0.2])
      m.cylinder(x + s, y + h + 0.16, z, 0.14, 0.11, 0.4, rgb('#8a4f38'), 7);
  }

  private cottage(kind: FacadeKind, chimneyColor: string) {
    const { b, rng } = this;
    this.walls(kind, b.w, b.d, this.foundation([rectangle(b.w, b.d)]), b.h);
    const h = Math.min(b.w, b.d) * (0.42 + rng() * 0.12);
    this.gable(kind, b.w, b.d, b.h, h);
    const alongX = b.w >= b.d;
    if (this.detail > 0) {
      const [cx, cz] = alongX ? [b.w * 0.27, -b.d * 0.13] : [-b.w * 0.13, b.d * 0.27];
      this.chimney(cx, b.h + h * 0.4, cz, h * 0.6 + 1.1, rgb(chimneyColor));
      this.within(0, b.d / 2, 0, () => this.entrance('door', doorAt(b.w)));
    }
    // Dormers break up the slope that faces the street side.
    const long = Math.max(b.w, b.d);
    if (this.detail === 2 && long > 8.5)
      this.within(0, 0, alongX ? 0 : Math.PI / 2, () => {
        for (const along of long > 11 ? [-0.24, 0.22] : [0.05])
          this.dormer(along * long, b.h + h * 0.22, Math.min(b.w, b.d) * 0.37);
      });
  }

  private castle() {
    const { b, details: m } = this;
    const tower = b.w < 10;
    this.walls('stone', b.w, b.d, this.foundation([rectangle(b.w, b.d)]), b.h);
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
    this.within(0, b.d / 2, 0, () => this.entrance('portal'));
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
    const wood = TIMBER;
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
    const ground = this.foundation([rectangle(b.w + 0.7, b.d + 0.7)]);
    for (let i = 0; i < floors; i++) {
      const k = 1 - i * 0.09;
      const [w, d] = [b.w * k, b.d * k];
      const y = i * this.floorHeight;
      this.walls('screens', w, d, i ? y : ground, y + this.floorHeight);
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
    if (this.detail > 0) this.within(0, b.d / 2, 0, () => this.entrance('door'));
  }

  /* ---------------- real buildings ---------------- */

  /** The way in, and awnings over the shops. */
  private groundFloor(
    walls: Point[],
    front: number,
    entrance: Entrance,
    shops: (wall: number) => boolean,
  ) {
    if (this.detail === 0) return;
    walls.forEach((a, i) => {
      const c = walls[(i + 1) % walls.length];
      const door = i === front;
      const awnings = this.detail === 2 && shops(i);
      if (!door && !awnings) return;
      this.atWall(a, c, (length) => {
        if (length < 2) return;
        const at = doorAt(length);
        // A narrow front has no room for a grand way in.
        if (door) this.entrance(length > (entrance === 'lobby' ? 6 : 9) ? entrance : 'door', at);
        if (awnings) this.awnings(length, door ? at : null);
      });
    });
  }

  /** Balconies on the walls along a street, above any shops. */
  private balconies(
    walls: Point[],
    kind: FacadeKind,
    floors: number,
    shops: (wall: number) => boolean,
  ) {
    const [luck, parity] = [this.rng(), this.rng() < 0.5 ? 0 : 1];
    const guard: Guard =
      kind !== 'concrete' && (kind !== 'punched' || luck < 0.8)
        ? 'bars'
        : luck < 0.6
          ? 'solid'
          : 'glass';
    for (const i of this.b.fronts ?? [])
      this.atWall(walls[i], walls[(i + 1) % walls.length], (length) => {
        if (length < 5) return;
        const at = (floor: number) => floor * this.floorHeight;
        const lowest = shops(i) ? 2 : 1;
        if (kind === 'classic') {
          // One long balcony on the best floor, and one under the roof.
          for (const floor of floors > 4 ? [lowest, floors - 1] : floors > 2 ? [lowest] : [])
            this.balcony(FRONT, 0, at(floor), length - 0.7, guard, 0.62);
          return;
        }
        const bays = Math.max(1, Math.round(length / BAY_WIDTH));
        const pitch = length / bays;
        for (let k = 0; k < bays; k++)
          if (bays < 3 || k % 2 === parity)
            for (let floor = lowest; floor < Math.min(floors, 16); floor++)
              this.balcony(
                FRONT,
                -length / 2 + (k + 0.5) * pitch,
                at(floor),
                Math.min(2.7, pitch - 0.3),
                guard,
              );
      });
  }

  /**
   * Slopes that rise from every wall at once and meet over the middle: hipped
   * roofs, mansards and spires over any outline. `knots` give the height at
   * distances from the wall.
   */
  private slopes(
    rings: Point[][],
    y: number,
    knots: [number, number][],
    over: number,
    sheet: boolean,
  ) {
    const cover = sheet ? this.details : this.tiles;
    const k = 1 / SURFACE_METERS.tiles;
    const height = (s: number) => {
      let i = 1;
      while (i < knots.length - 1 && s > knots[i][0]) i++;
      const [[s0, h0], [s1, h1]] = [knots[i - 1], knots[i]];
      return h0 + ((s - s0) / (s1 - s0)) * (h1 - h0);
    };
    const eaves = rings.map((ring) => offsetRing(ring, -over));
    let depth = knots[knots.length - 1][0] + over;
    // Slopes from the street and from a courtyard meet halfway.
    for (const hole of eaves.slice(1))
      for (const [x, z] of hole)
        eaves[0].forEach(([ax, az], i) => {
          const [bx, bz] = eaves[0][(i + 1) % eaves[0].length];
          const [ex, ez] = [bx - ax, bz - az];
          const t = clamp(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1), 0, 1);
          depth = Math.min(depth, Math.hypot(x - ax - ex * t, z - az - ez * t) / 2 - 0.1);
        });
    if (depth < 0.3) return this.deck(rings, y);
    let roofs = eaves.map((ring) => shrinkRing(ring, depth));
    // Where one ring has to stop early, the flat middle starts there for all.
    const reach = (bands: Band[]) => (bands.length ? bands[bands.length - 1].s1 : 0);
    const end = Math.min(...roofs.map(({ bands }) => reach(bands)));
    if (rings.length > 1) roofs = eaves.map((ring) => shrinkRing(ring, end));

    if (sheet) this.details.material(0.48, 0.5);
    for (const { bands } of roofs)
      for (const { from, to, s0, s1 } of bands) {
        const cuts = [
          s0,
          ...knots.map(([s]) => s + over).filter((s) => s > s0 + 1e-3 && s < s1 - 1e-3),
          s1,
        ];
        const at = (s: number) => {
          const t = (s - s0) / (s1 - s0);
          return from.map(([x, z], i): Point => [x + (to[i][0] - x) * t, z + (to[i][1] - z) * t]);
        };
        for (let c = 1; c < cuts.length; c++) {
          const [low, high] = [at(cuts[c - 1]), at(cuts[c])];
          const [d0, d1] = [cuts[c - 1] - over, cuts[c] - over];
          const [h0, h1] = [height(d0), height(d1)];
          const steep = (h1 - h0) / (d1 - d0);
          const len = Math.hypot(steep, 1);
          from.forEach(([ax, az], i) => {
            const j = (i + 1) % from.length;
            const [tx, tz] = unit(from[j][0] - ax, from[j][1] - az);
            const n: Vec3 = [(-tz * steep) / len, 1 / len, (tx * steep) / len];
            const corner = ([x, z]: Point, d: number, h: number) =>
              cover.vertex(
                [x, y + h, z],
                n,
                (x * tx + z * tz) * k,
                Math.hypot(d + over, h) * k,
                this.roof,
              );
            const [a, b] = [corner(low[i], d0, h0), corner(low[j], d0, h0)];
            const [q, p] = [corner(high[j], d1, h1), corner(high[i], d1, h1)];
            // Where a wall shrinks away beside a needle-sharp corner, one of the two ways to
            // split its slope folds over.
            const folds = side(low[i], high[j], high[i]) > 0;
            cover.triangle(a, b, folds ? p : q);
            cover.triangle(folds ? b : a, q, p);
          });
        }
      }
    const top = roofs.map(({ rest }) => rest);
    if (top[0].length > 2) this.deck(top, y + height(end - over), 0, scale(this.roof, 0.8));
    if (this.detail > 0) {
      this.details.material(0.82);
      const trim = mix(this.wall, over > 0.3 ? TIMBER : CONCRETE, over > 0.3 ? 0.7 : 0.35);
      // In the shade of the tiles; as bright as the wall it would glitter from afar.
      this.ledge(rings, y + height(-over) - 0.22, over, 0.18, scale(trim, 0.55));
    }
  }

  /** A dome or an onion on a drum in the middle of the roof. */
  private crown(shape: 'dome' | 'onion', r: number, y: number, h: number, color: Rgb) {
    const m = this.details;
    const drum = Math.min(1.8, r * 0.35);
    const profile =
      shape === 'dome'
        ? [
            [1, 0],
            [0.98, 0.2],
            [0.91, 0.41],
            [0.79, 0.61],
            [0.62, 0.78],
            [0.42, 0.91],
            [0.2, 0.98],
            [0.02, 1],
          ]
        : [
            [0.8, 0],
            [0.96, 0.1],
            [1, 0.2],
            [0.93, 0.34],
            [0.72, 0.48],
            [0.44, 0.61],
            [0.22, 0.74],
            [0.1, 0.87],
            [0.02, 1],
          ];
    m.material(0.85);
    m.cylinder(0, y, 0, r * 0.96, r * 0.96, drum, mix(this.wall, WHITE, 0.2), 28, false);
    m.material(0.36, 0.3);
    for (let i = 1; i < profile.length; i++) {
      const [[r0, h0], [r1, h1]] = [profile[i - 1], profile[i]];
      m.cylinder(0, y + drum + h * h0, 0, r * r0, r * r1, h * (h1 - h0), color, 28, false);
    }
    m.material(0.22, 0.85);
    m.cylinder(0, y + drum + h * 0.98, 0, 0.09, 0.03, 0.8 + r * 0.25, rgb('#c9a24a'), 6);
  }

  /** A real building: walls on its true outline, under the roof it has or most likely has. */
  private mapped() {
    const { b, rng, details: m, options } = this;
    const { look } = b;
    const near = (ring: Point[]) => ring.map(([x, z]): Point => [x - b.x, z - b.z]);
    const rings = b.ring ? [b.ring, ...(b.holes ?? [])].map(near) : [rectangle(b.w, b.d)];
    const base = b.base ?? 0;
    const top = base + b.h;
    const floors = Math.max(1, Math.round(b.h / this.floorHeight));
    const short = Math.min(b.w, b.d);
    const pitched = options.style.roofType !== 'flat';
    const kind = look?.facade ?? KIND[options.styleId];
    const rise = look?.rise ?? (pitched ? Math.min(4.5, short * 0.35) : 0);
    const shape: RoofShape = look?.shape ?? (pitched ? 'hipped' : 'flat');
    const shops = (wall: number) => !!look?.shops && floors > 1 && !!b.shopfronts?.includes(wall);
    const works = kind === 'warehouse' || kind === 'factory';
    const glassy = kind === 'curtain' || kind === 'panel';
    const trim = mix(this.wall, WHITE, 0.14);
    // A mapped building that faces no street shows no door.
    const front = b.front ?? (b.fronts ? -1 : 0);
    const sheet = !!look?.sheet;

    this.shell(kind, rings, base || this.foundation(rings), base, top, shops, front);
    if (base)
      this.fill(
        rings,
        (p) => this.membrane.vertex([p[0], base, p[1]], [0, -1, 0], p[0] / 4, p[1] / 4, this.roof),
        false,
      );

    /* roof */
    if (shape === 'gabled') {
      // Terraces turn their eaves to the street; deep narrow houses their gable.
      const long = Math.max(b.w, b.d) > short * 1.9;
      const alongX = long || b.front === undefined ? b.w >= b.d : front % 2 === 0;
      this.gable(kind, b.w, b.d, top, rise, alongX, sheet);
      if (look?.chimney && this.detail > 0) {
        const [cx, cz] = alongX ? [b.w * 0.3, -b.d * 0.1] : [-b.w * 0.1, b.d * 0.3];
        this.chimney(cx, top + rise * 0.5, cz, rise * 0.5 + 1, mix(this.wall, CONCRETE, 0.4));
      }
      if (look?.chimney && this.detail === 2 && rise > 2.6 && (alongX ? b.w : b.d) > 7)
        this.within(0, 0, alongX ? 0 : Math.PI / 2, () =>
          this.dormer(0, top + rise * 0.24, (alongX ? b.d : b.w) * 0.37),
        );
    } else if (shape === 'sawtooth') this.sawtooth(b.w, b.d, top);
    else if (shape === 'hipped' || shape === 'pyramidal')
      this.slopes(
        rings,
        top,
        [
          [0, 0],
          [short / 2, rise],
        ],
        floors > 4 ? 0.25 : 0.45,
        sheet,
      );
    else if (shape === 'mansard') {
      const steep = Math.min(1.3, short * 0.2);
      // Dormers stand out from the slope from just above their sill.
      const back = (-steep * 0.6) / (rise * 0.82);
      this.slopes(
        rings,
        top,
        [
          [0, 0],
          [steep, rise * 0.82],
          [short / 2, rise],
        ],
        0.3,
        sheet,
      );
      if (this.detail === 2)
        rings[0].forEach((a, i) =>
          this.atWall(a, rings[0][(i + 1) % rings[0].length], (length) => {
            const bays = Math.floor(length / BAY_WIDTH);
            for (let k = 0; k < bays; k++)
              this.dormer(-length / 2 + ((k + 0.5) * length) / bays, top + 0.35, back);
          }),
        );
    } else {
      m.material(glassy ? 0.35 : 0.84, glassy ? 0.5 : 0);
      this.parapet(
        rings,
        top,
        base ? 0.35 : works ? 0.5 : glassy ? 1.5 : 0.9,
        mix(this.wall, CONCRETE, 0.3),
      );
      const domed = shape === 'dome' || shape === 'onion';
      this.deck(rings, top + 0.03, 1, domed ? rgb('#77756f') : this.roof);
      if (domed) this.crown(shape, short * (base ? 0.5 : 0.34), top + 0.03, rise, this.roof);
      else if (this.detail > 0 && b.w * b.d > 60 && !base) {
        const inside = b.ring && ((x: number, z: number) => insideRings(x, z, rings));
        const [w, d] = b.ring ? [short * 1.1, short * 1.1] : [b.w, b.d];
        this.plant(w, d, top + 0.03, floors, 0, 0, inside || undefined);
      }
      if (floors > 28 && !base) this.mast(top, 7 + rng() * 8);
    }
    if (this.detail === 0) return;

    /* walls */
    m.material(0.85);
    const eaves = shape === 'gabled' || shape === 'hipped' || shape === 'pyramidal';
    if (kind === 'classic') {
      this.ledge(rings, top - 0.42, eaves ? 0.2 : 0.42, 0.36, trim);
      if (floors > 2) this.ledge(rings, base + this.floorHeight - 0.12, 0.13, 0.22, trim);
    } else if (!glassy && !works && !eaves && !base) this.ledge(rings, top - 0.14, 0.1, 0.28, trim);
    if (this.detail === 2 && kind === 'ribbon' && floors <= 30)
      for (let k = look?.shops ? 2 : 1; k < floors; k++)
        this.ledge(rings, base + k * this.floorHeight - 0.18, 0.16, 0.2, trim);
    if (this.detail === 2 && glassy) {
      m.material(0.3, 0.75);
      for (const ring of rings)
        ring.forEach((a, i) =>
          this.atWall(a, ring[(i + 1) % ring.length], (length) => {
            const bays = Math.max(1, Math.round(length / BAY_WIDTH));
            const from = look?.shops ? base + this.floorHeight : base;
            for (let k = 0; k <= bays; k += kind === 'panel' ? 2 : 1)
              m.box(
                -length / 2 + (k * length) / bays,
                from,
                0.09,
                0.1,
                top - from,
                0.2,
                METAL,
                '+z+x-x',
              );
          }),
        );
    }
    if (base) return;
    if (works && front >= 0)
      this.atWall(rings[0][front], rings[0][(front + 1) % rings[0].length], (length) => {
        if (length > 5) this.gates(length);
      });
    else
      this.groundFloor(
        rings[0],
        front,
        floors < 4 ? 'door' : RECENT.test(kind) ? 'lobby' : 'portal',
        shops,
      );
    if (look?.balconies && this.detail === 2) this.balconies(rings[0], kind, floors, shops);
  }

  /* ---------------- */

  add(b: BuildingInstance, detail: number) {
    const { style, override, styleId, growth } = this.options;
    this.b = b;
    this.detail = detail;
    this.rng = mulberry32(hashString(`${b.x.toFixed(1)},${b.z.toFixed(1)}`));
    const walls = override?.walls ?? (b.look ? [b.look.wall] : style.walls);
    const roofs = override?.roofs ?? (b.look ? [b.look.roof] : style.roofs);
    this.wall = rgb(walls[b.colorIndex % walls.length], 0.94 + this.rng() * 0.12);
    this.roof = rgb(roofs[b.colorIndex % roofs.length]);
    this.floorHeight = b.look?.storey ?? style.floorHeight;
    const { delay, from } = growth?.(b) ?? { delay: 0, from: 1 };
    // Roofs and masts rise with the walls, so they count as height here.
    const low = Math.min(b.y, b.footing ?? b.y);
    const height = b.y - low + (b.base ?? 0) + b.h + 12;
    for (const mesh of this.framed) {
      mesh.grow = [low, height, delay, from];
      mesh.frame(b.x, b.y, b.z, b.ring ? 0 : b.rotation);
    }
    if (b.look || b.ring || b.base) this.mapped();
    else if (styleId === 'industrial') this.industrial();
    else if (styleId === 'japanese') this.pagoda();
    else if (styleId === 'medieval') {
      if (b.h > 20) this.castle();
      else this.cottage('halftimber', '#8c7f70');
    } else if (styleId === 'nordic') this.cottage('boards', '#7c4a3a');
    else if (b.hasRoof) this.cottage('punched', '#8d5b4a');
    else this.contemporary();
  }

  finish(): ArchitectureMeshes {
    const built = (mesh: MeshBuilder) => (mesh.empty ? null : mesh.build());
    return {
      facades: Array.from(this.facades, ([kind, mesh]) => [kind, mesh.build()]),
      membrane: built(this.membrane),
      tiles: built(this.tiles),
      details: built(this.details),
      guards: built(this.guards),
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
/** Whether an outline turns enough at a point to have a corner there. */
const turns = (ring: Point[], i: number) => {
  const [a, p, c] = [
    ring[(i + ring.length - 1) % ring.length],
    ring[i],
    ring[(i + 1) % ring.length],
  ];
  const [ux, uz] = unit(p[0] - a[0], p[1] - a[1]);
  const [vx, vz] = unit(c[0] - p[0], c[1] - p[1]);
  return ux * vx + uz * vz < 0.94;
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
