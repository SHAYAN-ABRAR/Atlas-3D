/**
 * What holds streets up and water back: bridges with their abutments and
 * piers, ramps, walls beside streets on a hillside, and quays.
 */

import { streetEdge } from '@/lib/worldgen/grading';
import { along, scatter } from '@/lib/worldgen/near';
import { PROMENADE } from '@/lib/worldgen/quays';
import {
  FREE,
  WALL_THICKNESS,
  besideStreet,
  raised,
  type RoadProfile,
} from '@/lib/worldgen/road-profile';
import type { BuildingStyle, GeneratedWorld } from '@/types/world';
import { rgb, type MeshBuilder, type Rgb, type Vec3 } from './mesh-builder';
import { SURFACE_METERS } from './textures';

/** How far a deck reaches below the pavement, and the edge beam that hides its rim. */
const DECK = 1.05;
const BEAM = 0.5;
const BEAM_WIDTH = 0.36;
/** What shows in the seams of pavement up in the air: about what the road texture averages. */
const ASPHALT: Rgb = [0.085, 0.083, 0.082];
/** Ramps lower than this stand on solid ground between walls. */
const SOLID_BELOW = 2.8;
/** Distance between bridge piers along a span, and at least this much from its ends. */
const PIER_SPACING = 13;
const PIER_OFF_BANK = 5;
const RAIL_HEIGHT = 1.05;

const CONCRETE: Record<BuildingStyle, string> = {
  modern: '#a3a6a8',
  cyberpunk: '#565c68',
  industrial: '#8d8983',
  japanese: '#a3a6a8',
  medieval: '#7c6e5c',
  nordic: '#7a7362',
};
/** Multiplies the texture of cut stone. */
const MASONRY: Record<BuildingStyle, string> = {
  modern: '#ddd6c9',
  cyberpunk: '#7b808d',
  industrial: '#c2bbb0',
  japanese: '#cbc8bf',
  medieval: '#c9bca5',
  nordic: '#bcb4a2',
};
/** Walls darken over this height, from where water keeps them wet to where they stay dry. */
const TIDE = 0.45;
/** A quay stands this far in front of the jump in the ground, which is drawn as bare earth. */
const FACE = 0.16;

export class StreetStructures {
  private readonly concrete: Rgb;
  private readonly dry: Rgb;
  private readonly wet: Rgb;
  private readonly coping: Rgb;
  /** The foot of a wall sees less of the sky. */
  private readonly shaded: Rgb;
  private readonly steel = rgb('#5d6366');
  /** Spots along every street and path on the ground, each with the room it needs. */
  private readonly streets: ReturnType<typeof scatter<{ x: number; z: number; clear: number }>>;

  constructor(
    private readonly gen: GeneratedWorld,
    /** Textured with pavers, with cut stone, and plain with a color of its own. */
    private readonly stone: MeshBuilder,
    private readonly masonry: MeshBuilder,
    private readonly plain: MeshBuilder,
    /** Size of the paver texture per metre. */
    private readonly scale: number,
    private readonly paved: boolean,
    style: BuildingStyle,
  ) {
    this.concrete = rgb(CONCRETE[style]);
    this.dry = rgb(MASONRY[style]);
    const [r, g, b] = this.dry;
    // Weed keeps the foot of a quay a dull green.
    this.wet = [r * 0.24, g * 0.27, b * 0.2];
    this.coping = rgb(MASONRY[style], 0.92);
    this.shaded = rgb(MASONRY[style], 0.62);
    const spots = (gen.roadPolylines ?? [])
      .filter((road) => road.deck === undefined)
      .flatMap((road) =>
        along(road.pts, 2).map(({ x, z }) => ({ x, z, clear: road.width / 2 + 1 })),
      );
    this.streets = scatter(spots, Math.max(12, ...spots.map((spot) => spot.clear + 5)));
  }

  /**
   * An upright stretch of wall between two points, seen from `toward`. Its
   * courses are laid at the same heights everywhere, whatever slope it stands on.
   */
  private wall(
    a: [number, number],
    b: [number, number],
    [a0, b0]: [number, number],
    [a1, b1]: [number, number],
    toward: Vec3,
    [sa, sb]: [number, number],
    foot = this.dry,
    head = foot,
  ) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, nz] = [(a[1] - b[1]) / len, (b[0] - a[0]) / len];
    const front = nx * toward[0] + nz * toward[2] >= 0;
    const n: Vec3 = front ? [nx, 0, nz] : [-nx, 0, -nz];
    const k = 1 / SURFACE_METERS.masonry;
    const m = this.masonry;
    const i = m.vertex([a[0], a0, a[1]], n, sa * k, a0 * k, foot);
    m.vertex([b[0], b0, b[1]], n, sb * k, b0 * k, foot);
    m.vertex([b[0], b1, b[1]], n, sb * k, b1 * k, head);
    m.vertex([a[0], a1, a[1]], n, sa * k, a1 * k, head);
    m.triangle(i, i + (front ? 1 : 2), i + (front ? 2 : 1));
    m.triangle(i, i + (front ? 2 : 3), i + (front ? 3 : 2));
  }

  /** A bar, `w` wide and `h` high, between two points on its underside. */
  private bar(m: MeshBuilder, a: Vec3, b: Vec3, w: number, h: number, color: Rgb) {
    const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
    const len = Math.hypot(dx, dz) || 1;
    const [ox, oz] = [(-dz / len) * (w / 2), (dx / len) * (w / 2)];
    const at = (p: Vec3, side: number, up: number): Vec3 => [
      p[0] + ox * side,
      p[1] + up,
      p[2] + oz * side,
    ];
    m.facing(at(a, -1, h), at(b, -1, h), at(b, 1, h), at(a, 1, h), [0, 1, 0], color);
    for (const side of [1, -1])
      m.facing(
        at(a, side, 0),
        at(b, side, 0),
        at(b, side, h),
        at(a, side, h),
        [ox * side, 0, oz * side],
        color,
      );
  }

  /** Posts, a handrail and two bars along points at their feet. */
  private railing(line: Vec3[], height = RAIL_HEIGHT) {
    const m = this.plain;
    m.material(0.42, 0.75);
    line.forEach((p, i) => {
      m.box(p[0], p[1], p[2], 0.055, height, 0.055, this.steel, '+x-x+z-z');
      if (!i) return;
      const lift = (q: Vec3, by: number): Vec3 => [q[0], q[1] + by, q[2]];
      this.bar(m, lift(line[i - 1], height), lift(p, height), 0.075, 0.05, this.steel);
      for (const share of [0.36, 0.68])
        this.bar(
          m,
          lift(line[i - 1], height * share),
          lift(p, height * share),
          0.03,
          0.03,
          this.steel,
        );
    });
    m.material(0.9, 0.02);
  }

  /** Without steel, the stone rim itself is what keeps carts on a bridge. */
  private parapet(rise: number) {
    return rise + (this.paved ? 0.34 : 0.85);
  }

  /** Whether pavement this high above the ground hangs free there. */
  private hangs(x: number, z: number, high: number, ground: number) {
    return high > 0.42 && (high > SOLID_BELOW || ground < this.gen.waterAt(x, z) + 0.1);
  }

  /**
   * The rim of a deck between two points `k`: a beam with a curb on top, and
   * below it the deck's side, or masonry down to the ground where `feet` are
   * given. `at` finds a point `o` past the pavement.
   */
  private rim(
    at: (k: 0 | 1, o: number, y: number) => Vec3,
    out: Vec3,
    curb: number,
    s: [number, number],
    feet?: [number, number],
  ) {
    const { plain: m, concrete } = this;
    const into: Vec3 = [-out[0], 0, -out[2]];
    const face = (o: number, y0: number, y1: number, toward: Vec3) =>
      m.facing(at(0, o, y0), at(1, o, y0), at(1, o, y1), at(0, o, y1), toward, concrete);
    const level = (o0: number, o1: number, y: number, up: number) =>
      m.facing(at(0, o0, y), at(1, o0, y), at(1, o1, y), at(0, o1, y), [0, up, 0], concrete);
    face(0, 0, curb, into);
    level(0, BEAM_WIDTH, curb, 1);
    face(BEAM_WIDTH, -BEAM, curb, out);
    level(-0.2, BEAM_WIDTH, -BEAM, -1);
    if (!feet) return face(-0.2, -DECK, -BEAM, out);
    const [a, b] = [at(0, 0.1, -BEAM), at(1, 0.1, -BEAM)];
    this.wall([a[0], a[2]], [b[0], b[2]], feet, [a[1], b[1]], out, s);
  }

  /** The edge of a junction up in the air between two streets. `at` finds a point `o` past its sidewalk. */
  corner(at: (k: number, o: number, y: number) => Vec3, count: number, rise: number) {
    const { gen, plain: m } = this;
    const curb = this.parapet(rise);
    let rail: Vec3[] = [];
    let s = 0;
    m.material(0.9, 0.02);
    for (let k = 0; k + 1 < count; k++) {
      const ends = [at(k, 0, 0), at(k + 1, 0, 0)];
      const ground = ends.map(([x, , z]) => gen.heightAt(x, z));
      const high = Math.max(ends[0][1] - ground[0], ends[1][1] - ground[1]);
      if (high < 0.42) {
        if (rail.length > 1 && this.paved) this.railing(rail, 0.75);
        rail = [];
        continue;
      }
      const beyond = at(k, 1, 0);
      const out: Vec3 = [beyond[0] - ends[0][0], 0, beyond[2] - ends[0][2]];
      const step = Math.hypot(ends[1][0] - ends[0][0], ends[1][2] - ends[0][2]);
      const open = ends.some(([x, y, z], e) => this.hangs(x, z, y - ground[e], ground[e]));
      this.rim(
        (e, o, y) => at(k + e, o, y),
        out,
        curb,
        [s, s + step],
        open ? undefined : [ground[0] - 0.6, ground[1] - 0.6],
      );
      s += step;
      if (!rail.length) rail.push(at(k, BEAM_WIDTH / 2, curb));
      if (k % 2 || k + 2 === count) rail.push(at(k + 1, BEAM_WIDTH / 2, curb));
    }
    if (rail.length > 1 && this.paved) this.railing(rail, 0.75);
  }

  /**
   * The bed of a junction up in the air, and what boats see of one over water.
   * On land the ground closes the seams between the pieces of its pavement.
   * `around` follows its corners at a distance past the edge; `at` finds the pavement above.
   */
  soffit(
    x: number,
    z: number,
    around: (past: number) => [number, number][][],
    at: (x: number, z: number) => number,
  ) {
    const { gen, plain: m, concrete } = this;
    const fan = (ring: [number, number][], up: 1 | -1, below: number, color: Rgb) => {
      const n: Vec3 = [0, up, 0];
      const centre = m.vertex([x, at(x, z) - below, z], n, 0, 0, color);
      const ids = ring.map(([px, pz]) => m.vertex([px, at(px, pz) - below, pz], n, 0, 0, color));
      ring.forEach(([ax, az], k) => {
        const [bx, bz] = ring[(k + 1) % ring.length];
        const flip = ((ax - x) * (bz - z) - (az - z) * (bx - x)) * up < 0;
        const [a, b] = [ids[k], ids[(k + 1) % ring.length]];
        m.triangle(centre, flip ? a : b, flip ? b : a);
      });
    };
    const rims = around(0.1);
    m.material(0.9, 0.02);
    if (rims.flat().some(([px, pz]) => at(px, pz) - gen.heightAt(px, pz) > 0.3)) {
      const bed = rims.flatMap((rim, i) => {
        // It reaches a little under each street.
        const [[ax, az], [bx, bz]] = [rim[rim.length - 1], rims[(i + 1) % rims.length][0]];
        const len = Math.hypot(bx - ax, bz - az) || 1;
        const by = ((bz - az) * (ax - x) - (bx - ax) * (az - z) < 0 ? -0.8 : 0.8) / len;
        const [ox, oz] = [(bz - az) * by, (ax - bx) * by];
        return [...rim, [ax + ox, az + oz], [bx + ox, bz + oz]] as [number, number][];
      });
      fan(bed, 1, 0.16, this.paved ? ASPHALT : this.shaded);
    }
    const y = at(x, z);
    const ground = gen.heightAt(x, z);
    if (!this.hangs(x, z, y - ground, ground)) return;
    fan(around(-0.2).flat(), -1, DECK, concrete);
    if (y - ground < 1.4) return;
    m.cylinder(x, ground - 0.6, z, 0.62, 0.56, y - ground + 0.6 - DECK, concrete, 12, false);
  }

  /** Decks over water, flyovers and the ramps that lead up to them. `rise` is the height of the sidewalk. */
  bridge(road: RoadProfile, outer: number, rise: number) {
    const { gen, plain: m, concrete } = this;
    const high = (i: number) => road.y[i] - road.ground[i];
    const hollow = (i: number) => this.hangs(road.x[i], road.z[i], high(i), road.ground[i]);
    /** Whether the span carries on for a while on both sides. */
    const offBank = (i: number) =>
      [1, -1].every((by) => {
        let k = i;
        while (k in road.s && hollow(k) && Math.abs(road.s[k] - road.s[i]) < PIER_OFF_BANK) k += by;
        return !(k in road.s) || hollow(k);
      });
    /** Where the deck beside this one begins, if they are one bridge. */
    const joined = (n: number, i: number) => road.seam[n][i] < FREE;
    let sincePier = PIER_SPACING * 0.5; // first pier lands mid-span, not at the shore
    const rails: [Vec3[], Vec3[]] = [[], []];
    const endRail = (rail: Vec3[]) => {
      if (rail.length > 1 && this.paved) this.railing(rail, 0.75);
      rail.length = 0;
    };
    m.material(0.9, 0.02);
    for (let i = 0; i + 1 < road.n; i++) {
      const j = i + 1;
      if (!raised(road, i) && !raised(road, j)) {
        rails.forEach(endRail);
        sincePier = PIER_SPACING * 0.5;
        continue;
      }
      const open = hollow(i) || hollow(j);
      const curb = this.parapet(rise);
      [1, -1].forEach((side, n) => {
        const at = (k: number, o: number, y: number): Vec3 => [
          road.x[k] + road.nx[k] * (outer + o) * side,
          road.y[k] + y,
          road.z[k] + road.nz[k] * (outer + o) * side,
        ];
        if (joined(n, i) && joined(n, j)) return endRail(rails[n]);
        // A ramp stands on the ground beside it.
        const foot = (k: number) => {
          const [x, , z] = at(k, BEAM_WIDTH, 0);
          return Math.min(gen.heightAt(x, z), road.ground[k]) - 0.6;
        };
        this.rim(
          (k, o, y) => at(k ? j : i, o, y),
          [road.nx[i] * side, 0, road.nz[i] * side],
          curb,
          [road.s[i], road.s[j]],
          open ? undefined : [foot(i), foot(j)],
        );
        if (!rails[n].length) rails[n].push(at(i, BEAM_WIDTH / 2, curb));
        rails[n].push(at(j, BEAM_WIDTH / 2, curb));
      });
      if (!open) {
        sincePier = PIER_SPACING * 0.5;
        continue;
      }
      const under = (k: number, side: number): Vec3 => {
        const n = side > 0 ? 0 : 1;
        const o = (joined(n, k) ? road.seam[n][k] : outer - 0.2) * side;
        return [road.x[k] + road.nx[k] * o, road.y[k] - DECK, road.z[k] + road.nz[k] * o];
      };
      m.facing(under(i, -1), under(j, -1), under(j, 1), under(i, 1), [0, -1, 0], concrete);
      const angle = Math.atan2(-(road.z[j] - road.z[i]), road.x[j] - road.x[i]);
      // An abutment carries each end of the span: a heavy block set into the bank.
      const lands = (k: number) => k < 0 || k >= road.n || !(raised(road, k) && hollow(k));
      for (const [k, back] of [
        [i, -1],
        [j, 1],
      ] as const)
        if (lands(k) && k > 0 && k < road.n - 1) {
          const foot = Math.min(road.ground[i], road.ground[j]) - 0.8;
          const top = road.y[k] - BEAM - 0.02;
          m.frame(road.x[k], foot, road.z[k], angle);
          m.box(back * 0.75, 0, 0, 1.5, top - foot, outer * 2 + 0.24, concrete, '+x-x+y+z-z');
          m.frame(0, 0, 0);
        }
      // Piers march down the span, but only where there is real depth.
      sincePier += road.s[j] - road.s[i];
      const spacing = high(i) > 4 ? 24 : PIER_SPACING;
      if (sincePier < spacing || high(i) <= 1.4 || !offBank(i)) continue;
      const across = Math.min(outer * 1.5, Math.max(1.4, road.width * 0.55));
      // A span stretches to clear the street below, as far as a beam will carry.
      const blocked = this.streets(road.x[i], road.z[i]).some(({ x, z, clear }) => {
        const [dx, dz] = [x - road.x[i], z - road.z[i]];
        const off = dx * road.nx[i] + dz * road.nz[i];
        const past = off - Math.max(-across / 2, Math.min(across / 2, off));
        return Math.hypot(dx - (off - past) * road.nx[i], dz - (off - past) * road.nz[i]) < clear;
      });
      if (blocked && sincePier < spacing + 26) continue;
      sincePier = 0;
      const shaft = high(i) + 0.6 - DECK - 0.7;
      m.frame(road.x[i], road.ground[i] - 0.6, road.z[i], angle);
      if (high(i) > 4) {
        const spots = across > 4 ? [-across / 3, across / 3] : [0];
        for (const z of spots) m.cylinder(0, 0, z, 0.62, 0.56, shaft, concrete, 12, false);
      } else {
        // Rounded ends part the current.
        m.box(0, 0, 0, 1, shaft, across, concrete, '+x-x');
        for (const z of [-across / 2, across / 2])
          m.cylinder(0, 0, z, 0.5, 0.5, shaft, concrete, 10);
      }
      m.box(
        0,
        shaft,
        0,
        1.5,
        0.72,
        Math.min(outer * 2 - 0.6, across * 1.5),
        concrete,
        '+x-x-y+z-z',
      );
      m.frame(0, 0, 0);
    }
    rails.forEach(endRail);
  }

  /** Walls where a street was cut into a hillside or built up above it. */
  streetWalls(road: RoadProfile, rise: number) {
    const edge = streetEdge(road);
    const { stone, scale } = this;
    [1, -1].forEach((side, n) => {
      const ground = road.walls?.[n];
      if (!ground) return;
      const has = (i: number) => i >= 0 && i < road.n && !Number.isNaN(ground[i]);
      let rail: Vec3[] = [];
      const endRail = () => {
        if (rail.length > 1 && this.paved) this.railing(rail);
        rail = [];
      };
      for (let i = 0; i + 1 < road.n; i++) {
        const j = i + 1;
        if (!has(i) || !has(j)) {
          endRail();
          continue;
        }
        const s: [number, number] = [road.s[i], road.s[j]];
        const at = (k: number, o: number) => besideStreet(road, k, edge + o, side);
        const out: Vec3 = [road.nx[i] * side, 0, road.nz[i] * side];
        const into: Vec3 = [-out[0], 0, -out[2]];
        const uphill = ground[i] + ground[j] > road.y[i] + road.y[j];
        // A wall holds the hill a step above the grass, or the street a step above the drop.
        const [ti, tj] = uphill
          ? [ground[i] + 0.22, ground[j] + 0.22]
          : [road.y[i] + rise + 0.12, road.y[j] + rise + 0.12];
        const T = WALL_THICKNESS;
        if (uphill) {
          this.wall(
            at(i, 0),
            at(j, 0),
            [road.y[i] - 0.4, road.y[j] - 0.4],
            [ti, tj],
            into,
            s,
            this.shaded,
            this.dry,
          );
          this.wall(at(i, T), at(j, T), [road.y[i] - 0.4, road.y[j] - 0.4], [ti, tj], out, s);
        } else {
          this.wall(
            at(i, T),
            at(j, T),
            [ground[i] - 0.8, ground[j] - 0.8],
            [ti, tj],
            out,
            s,
            this.shaded,
            this.dry,
          );
          this.wall(at(i, 0), at(j, 0), [road.y[i] - 0.1, road.y[j] - 0.1], [ti, tj], into, s);
        }
        // Coping: a slab a little wider than the wall.
        const cap = (k: number, o: number, y: number): Vec3 => {
          const [x, z] = at(k, o);
          return [x, y, z];
        };
        const lip = 0.05;
        const slab = 0.1;
        const uv = [s[0] * scale, 0, s[1] * scale, 0.1] as [number, number, number, number];
        const { coping } = this;
        stone.facing(
          cap(i, -lip, ti + slab),
          cap(j, -lip, tj + slab),
          cap(j, T + lip, tj + slab),
          cap(i, T + lip, ti + slab),
          [0, 1, 0],
          coping,
          uv,
        );
        stone.facing(
          cap(i, -lip, ti - 0.02),
          cap(j, -lip, tj - 0.02),
          cap(j, -lip, tj + slab),
          cap(i, -lip, ti + slab),
          into,
          coping,
          uv,
        );
        stone.facing(
          cap(i, T + lip, ti - 0.02),
          cap(j, T + lip, tj - 0.02),
          cap(j, T + lip, tj + slab),
          cap(i, T + lip, ti + slab),
          out,
          coping,
          uv,
        );
        for (const [k, other, end] of [
          [i, j, !has(i - 1)],
          [j, i, !has(j + 1)],
        ] as const) {
          if (!end) continue;
          const [top, foot] = [(k === i ? ti : tj) + slab, Math.min(ground[k], road.y[k]) - 0.6];
          this.wall(
            at(k, 0),
            at(k, T),
            [foot, foot],
            [top, top],
            [road.x[k] - road.x[other], 0, road.z[k] - road.z[other]],
            [0, T],
          );
        }
        if (uphill) endRail();
        else {
          if (!rail.length) rail.push(cap(i, T / 2, ti + slab));
          rail.push(cap(j, T / 2, tj + slab));
        }
      }
      endRail();
    });
  }

  /** Quay walls with a stone edge and a paved strip behind it. */
  quays() {
    const { gen, stone, plain, scale } = this;
    const edgeStone = this.coping;
    const paving = rgb('#b9b4a9');
    for (const { pts } of gen.quays ?? []) {
      const inland = pts.map((_, i): [number, number] => {
        const [a, b] = [pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]];
        const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        return [(a.z - b.z) / len, (b.x - a.x) / len];
      });
      const at = (i: number, o: number, y: number): Vec3 => [
        pts[i].x + inland[i][0] * o,
        y,
        pts[i].z + inland[i][1] * o,
      ];
      const face = (i: number, o = -FACE): [number, number] => {
        const [x, , z] = at(i, o, 0);
        return [x, z];
      };
      const last = pts.length - 1;
      for (const [k, next] of [
        [0, 1],
        [last, last - 1],
      ]) {
        const { x, z, y, level } = pts[k];
        const away: Vec3 = [x - pts[next].x, 0, z - pts[next].z];
        this.wall(face(k), face(k, 0.1), [level - 2, level - 2], [y, y], away, [0, FACE + 0.1]);
      }
      let s = 0;
      let rail: Vec3[] = [];
      let bollard = 4;
      const endRail = () => {
        if (rail.length > 1 && this.paved) this.railing(rail);
        rail = [];
      };
      for (let i = 0; i + 1 < pts.length; i++) {
        const j = i + 1;
        const [a, b] = [pts[i], pts[j]];
        const step = Math.hypot(b.x - a.x, b.z - a.z);
        const [s0, s1] = [s, s + step];
        s = s1;
        const out: Vec3 = [-inland[i][0], 0, -inland[i][1]];
        const into: Vec3 = [inland[i][0], 0, inland[i][1]];
        const open = a.open || b.open;
        const drop = open ? 0.3 : 0;
        const spots: [[number, number], [number, number]] = [face(i), face(j)];
        // Weed and damp darken the wall up to where the water reaches.
        const up = (by: number): [number, number] => [
          Math.min(a.level + by, a.y - drop - 0.1),
          Math.min(b.level + by, b.y - drop - 0.1),
        ];
        const [soaked, damp] = [up(0.08), up(0.08 + TIDE)];
        this.wall(...spots, [a.level - 2, b.level - 2], soaked, out, [s0, s1], this.wet);
        this.wall(...spots, soaked, damp, out, [s0, s1], this.wet, this.dry);
        this.wall(...spots, damp, [a.y - drop, b.y - drop], out, [s0, s1]);
        if (open) {
          endRail();
          continue;
        }
        const quad = (o0: number, y0: number, o1: number, y1: number, toward: Vec3, color: Rgb) =>
          stone.facing(
            at(i, o0, a.y + y0),
            at(j, o0, b.y + y0),
            at(j, o1, b.y + y1),
            at(i, o1, a.y + y1),
            toward,
            color,
            [s0 * scale, o0 * scale, s1 * scale, (o1 + Math.abs(y1 - y0)) * scale],
          );
        const lip = -FACE - 0.08;
        quad(lip, -0.16, lip, 0.14, out, edgeStone);
        quad(lip, 0.14, 0.48, 0.14, [0, 1, 0], edgeStone);
        quad(0.48, 0.02, 0.48, 0.14, into, edgeStone);
        quad(0.48, 0.02, PROMENADE, 0.02, [0, 1, 0], paving);
        quad(PROMENADE, -0.4, PROMENADE, 0.02, into, paving);
        if (Math.min(a.y - a.level, b.y - b.level) > 1.4) {
          if (!rail.length) rail.push(at(i, 0.2, a.y + 0.14));
          rail.push(at(j, 0.2, b.y + 0.14));
          continue;
        }
        endRail();
        bollard -= step;
        if (bollard > 0) continue;
        // Low quays are for boats: cast iron to moor them to.
        bollard = 11;
        const [x, y, z] = at(j, 0.24, b.y + 0.14);
        plain.material(0.5, 0.6);
        plain.cylinder(x, y, z, 0.15, 0.11, 0.38, rgb('#33383a'), 8, false);
        plain.cylinder(x, y + 0.38, z, 0.17, 0.15, 0.1, rgb('#33383a'), 8);
        plain.material(0.9, 0.02);
      }
      endRail();
    }
  }
}
