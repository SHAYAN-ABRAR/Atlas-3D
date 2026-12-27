import * as THREE from 'three';
import { yellowCentreLines } from '@/lib/geo';
import { UNPAVED_STYLES } from '@/lib/worldgen/city';
import { CURB_HEIGHT, CURB_WIDTH, SIDEWALK_WIDTH } from '@/lib/worldgen/grading';
import { along, pastFloor, scatter } from '@/lib/worldgen/near';
import { outlineOf } from '@/lib/worldgen/place';
import {
  FREE,
  raised,
  roadSurface,
  roomBeside,
  type RoadProfile,
} from '@/lib/worldgen/road-profile';
import { clamp, lerp } from '@/lib/utils';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { MeshBuilder, rgb, type Rgb, type Vec3 } from './mesh-builder';
import { StreetStructures } from './road-structures';
import { SURFACE_METERS } from './textures';

export interface Lamp {
  x: number;
  y: number;
  z: number;
  /** Direction the arm reaches, towards the street. */
  rotation: number;
}

export interface RoadMeshes {
  pavement: THREE.BufferGeometry | null;
  /** Curbs, sidewalks, footpaths and the tops of quays. */
  walks: THREE.BufferGeometry | null;
  /** Quays and walls of cut stone. */
  masonry: THREE.BufferGeometry | null;
  paint: THREE.BufferGeometry | null;
  /** Bridges, flyovers and railings. */
  structure: THREE.BufferGeometry | null;
  lamps: Lamp[];
}

/** Asphalt that carries on past the edge of a street or junction where no sidewalk begins. */
const SHOULDER = 0.6;
const LAMP_SPACING = 27;
const MAX_LAMPS = 700;
/** Lamps keep this far from walls, where doors and awnings are. */
const LAMP_OFF_WALL = 1.5;
/** Paths steeper than this have steps of this height. */
const STAIRS = 0.25;
const STEP = 0.16;

const WHITE = rgb('#dcdad2');
const YELLOW = rgb('#d3a640');
const CURB = rgb('#d8d6cf');
const PAVER = rgb('#c3bfb6');
/** The back of a sidewalk, down in the dirt. */
const SKIRT = rgb('#c3bfb6', 0.45);
const RISER = rgb('#c3bfb6', 0.72);
const NEUTRAL = rgb('#ffffff');

/** Adds a level triangle that faces up, whichever way round its corners come. */
function flat(m: MeshBuilder, [a, b, c]: [number, number][], [i, j, k]: number[]) {
  const up = (b[1] - a[1]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[1] - a[1]);
  m.triangle(i, up ? j : k, up ? k : j);
}

/** Reads a street's cross-section at any distance along it. */
function section(road: RoadProfile, s: number) {
  let i = 0;
  let hi = road.n - 2;
  while (i < hi) {
    const mid = (i + hi + 1) >> 1;
    if (road.s[mid] <= s) i = mid;
    else hi = mid - 1;
  }
  const t = Math.min(1, Math.max(0, (s - road.s[i]) / (road.s[i + 1] - road.s[i] || 1)));
  const at = (a: Float32Array) => a[i] + (a[i + 1] - a[i]) * t;
  return { i, x: at(road.x), y: at(road.y), z: at(road.z), nx: at(road.nx), nz: at(road.nz) };
}

export function buildRoadMeshes(
  gen: GeneratedWorld,
  world: WorldState,
  leftHand = false,
): RoadMeshes {
  const surface = roadSurface(gen, world.water.enabled);
  const paved = !UNPAVED_STYLES.has(world.city.style);
  const sidewalks = world.roads.sidewalks;
  const pavement = new MeshBuilder();
  const lanes: number[] = [];
  const walks = new MeshBuilder();
  const masonry = new MeshBuilder();
  const paint = new MeshBuilder();
  const structure = new MeshBuilder({ surface: true });
  const lamps: Lamp[] = [];
  const asphalt = 1 / SURFACE_METERS.asphalt;
  const paver = 1 / SURFACE_METERS.sidewalk;
  const structures = new StreetStructures(
    gen,
    walks,
    masonry,
    structure,
    paver,
    paved,
    world.city.style,
  );

  /** Raised walkway width beside a street; 0 when it has none. */
  const walkOf = (road: RoadProfile) =>
    paved && sidewalks && !road.foot ? (road.walk ?? SIDEWALK_WIDTH) : 0;
  /** Unpaved streets get a low stone edging instead. */
  const edging = !paved && sidewalks;
  /** From the edge of the carriageway to the far side of the sidewalk or edging. */
  const rimOf = (road: RoadProfile) => {
    const walk = walkOf(road);
    return walk > 0 ? CURB_WIDTH + walk : edging ? 0.32 : 0;
  };

  /** A flight of steps from one cross-section of a path, its left and right end, to the next. */
  const stairs = (from: [Vec3, Vec3], to: [Vec3, Vec3]) => {
    const rise = to[0][1] - from[0][1];
    const count = Math.max(1, Math.round(Math.abs(rise) / STEP));
    const at = (side: 0 | 1, k: number, step: number): Vec3 => [
      lerp(from[side][0], to[side][0], k / count),
      lerp(from[side][1], to[side][1], clamp(step / count, 0, 1)),
      lerp(from[side][2], to[side][2], k / count),
    ];
    const down = Math.sign(-rise);
    const [ahead, across] = [
      [to[0][0] - from[0][0], to[0][2] - from[0][2]],
      [from[1][0] - from[0][0], from[1][2] - from[0][2]],
    ];
    const uv = [0, 0, Math.hypot(...across) * paver, 0.3 * paver] as [
      number,
      number,
      number,
      number,
    ];
    for (let k = 0; k <= count; k++) {
      // Treads lie on the slope at their middle, so walkers' feet stay close to them.
      const [before, after] = [k - 0.5, k + 0.5];
      const face: Vec3 = [ahead[0] * down, 0, ahead[1] * down];
      walks.facing(
        at(0, k, before),
        at(1, k, before),
        at(1, k, after),
        at(0, k, after),
        face,
        RISER,
        uv,
      );
      if (k === count) break;
      walks.facing(
        at(0, k, after),
        at(1, k, after),
        at(1, k + 1, after),
        at(0, k + 1, after),
        [0, 1, 0],
        PAVER,
        uv,
      );
      for (const side of [0, 1] as const) {
        const [a, b] = [at(side, k, after), at(side, k + 1, after)];
        const out: Vec3 = side ? [across[0], 0, across[1]] : [-across[0], 0, -across[1]];
        const low = (p: Vec3): Vec3 => [p[0], p[1] - STEP * 2, p[2]];
        walks.facing(low(a), low(b), b, a, out, RISER, uv);
      }
    }
  };

  /* ---------------- streets ---------------- */

  const walls = scatter(
    (gen.buildings ?? []).filter((b) => !b.base).flatMap((b) => along(outlineOf(b), 1.5, true)),
    LAMP_OFF_WALL * 2,
  );

  const floors = (gen.junctions ?? []).flatMap((j, ji) =>
    j.ring?.length > 2 ? [{ ...j, ji }] : [],
  );
  const widest = floors.flatMap((j) => j.ring.map(([x, z]) => Math.hypot(x - j.x, z - j.z)));
  const floorsAt = scatter(floors, Math.max(1, ...widest));
  /** Without a curb the edge of a street slopes into the ground, or onto the junction it borders. */
  const sloping = (x: number, z: number, y: number) => {
    for (const { ji, ring } of floorsAt(x, z)) {
      if (pastFloor(ring, x, z) > 0) continue;
      const level = surface.junctionAt(ji, x, z);
      if (Math.abs(level - y) < 0.6) return level;
    }
    const ground = gen.heightAt(x, z);
    return y - ground < 1 ? Math.min(y, ground - 0.08) : y;
  };

  /** How far a street without a sidewalk is paved past its carriageway where it ends. */
  const spills = new Map<string, number>();
  const centreLine = yellowCentreLines(gen.geo?.countryCode) ? YELLOW : WHITE;

  // Which ribbon ends open onto a real intersection, where people cross.
  const crossings = new Set<string>();
  (gen.junctions ?? []).forEach((j) => {
    const cars = (j.arms ?? []).filter((arm) => !surface.profiles[arm.ribbon]?.foot);
    if (cars.length < 3) return;
    for (const arm of cars) {
      const road = surface.profiles[arm.ribbon];
      if (road.length > 17 && road.width >= 5)
        crossings.add(`${arm.ribbon}:${arm.head ? 'head' : 'tail'}`);
    }
  });

  surface.profiles.forEach((road, ribbon) => {
    if (road.n < 2) return;
    const half = road.width / 2;
    const walk = walkOf(road);
    const curb = walk > 0 ? CURB_WIDTH : 0.32;
    // Right side first. Without room for a curb the pavement reaches the seam with the street beside it.
    const [rooms, rims] = [0, 1].map((what) =>
      [1, -1].map((side, n) =>
        Array.from({ length: road.n }, (_, i) => {
          const room =
            !road.foot && (walk > 0 || edging) ? roomBeside(road, i, side, curb + walk) : 0;
          if (!what) return room;
          const seam = road.seam[n][i];
          if (seam < FREE && !(room > 0)) return seam + 0.05;
          if (room > 0 || road.foot || !paved) return half;
          if (raised(road, i)) return half + (walk > 0 ? curb + walk : 0);
          return half + SHOULDER;
        }),
      ),
    );
    for (const i of [0, road.n - 1])
      [1, -1].forEach((side, n) =>
        spills.set(`${ribbon}:${i === 0}:${side}`, rooms[n][i] > 0 ? 0 : rims[n][i] - half),
      );
    const levelAt = (n: number, i: number) =>
      road.seam[n][i] < FREE ? road.seamLevel[n][i] : road.y[i];
    /** Where the pavement stays at its level, up to the slope at its edge if there is one. */
    const slopes = (n: number, i: number) =>
      rims[n][i] > half && road.seam[n][i] >= FREE && !raised(road, i);
    const level = (n: number, i: number) => (slopes(n, i) ? half : rims[n][i]);
    const target = road.foot && paved ? walks : pavement;
    const first: number[] = [];
    const edges: [Vec3, Vec3][] = [];
    for (let i = 0; i < road.n; i++) {
      const [right, left] = [1, -1].map((side, n): Vec3 => {
        const o = level(n, i) * side;
        const y = rooms[n][i] > 0 ? road.y[i] : levelAt(n, i);
        return [road.x[i] + road.nx[i] * o, y, road.z[i] + road.nz[i] * o];
      });
      edges.push([left, right]);
      // Slope along the street tilts its normal.
      const a = Math.max(0, i - 1);
      const b = Math.min(road.n - 1, i + 1);
      const run = road.s[b] - road.s[a] || 1;
      const tx = (road.x[b] - road.x[a]) / run;
      const tz = (road.z[b] - road.z[a]) / run;
      const grade = (road.y[b] - road.y[a]) / run;
      const len = Math.hypot(1, grade);
      const normal: Vec3 = [(-tx * grade) / len, 1 / len, (-tz * grade) / len];
      const color = road.foot && paved ? PAVER : NEUTRAL;
      const [ul, ur, v] = !paved
        ? [0, 1, road.s[i] / road.width]
        : [-rims[1][i] * paver, rims[0][i] * paver, road.s[i] * paver];
      if (target === pavement && paved) {
        first.push(target.vertex(left, normal, left[0] * asphalt, left[2] * asphalt, color));
        target.vertex(right, normal, right[0] * asphalt, right[2] * asphalt, color);
      } else {
        first.push(target.vertex(left, normal, ul, v, color));
        target.vertex(right, normal, ur, v, color);
      }
      // Wheels polish asphalt and frost cracks it; a dirt road shows its ruts in the texture.
      const lane = paved ? road.width / road.lanes : 0;
      if (target === pavement)
        lanes.push(-level(1, i), lane, road.s[i], level(0, i), lane, road.s[i]);
    }
    if (target === pavement)
      [1, -1].forEach((side, n) => {
        const corner = (i: number, edge: boolean) => {
          const o = (edge ? rims[n][i] : level(n, i)) * side;
          const [x, z] = [road.x[i] + road.nx[i] * o, road.z[i] + road.nz[i] * o];
          const y = edge && slopes(n, i) ? sloping(x, z, road.y[i]) : levelAt(n, i);
          lanes.push(0, 0, 0);
          return pavement.vertex([x, y, z], [0, 1, 0], x * asphalt, z * asphalt, NEUTRAL);
        };
        for (let i = 0, j = 1; j < road.n; i = j++) {
          if (!slopes(n, i) && !slopes(n, j)) continue;
          const [a, b, c, d] = [
            corner(i, false),
            corner(j, false),
            corner(i, true),
            corner(j, true),
          ];
          pavement.triangle(a, side > 0 ? c : b, side > 0 ? b : c);
          pavement.triangle(b, side > 0 ? c : d, side > 0 ? d : c);
        }
      });
    for (let i = 0; i + 1 < road.n; i++) {
      const a = first[i];
      const climb = Math.abs(road.y[i + 1] - road.y[i]) / (road.s[i + 1] - road.s[i] || 1);
      if (target === walks && climb > STAIRS) {
        stairs(edges[i], edges[i + 1]);
        continue;
      }
      target.triangle(a, a + 1, a + 2);
      target.triangle(a + 1, a + 3, a + 2);
    }
    if (road.foot) {
      // The curb a path stands on where it runs beside a street.
      if (paved)
        [1, -1].forEach((side, n) => {
          const at = (i: number, by: number): Vec3 => {
            const o = rims[n][i] * side;
            return [road.x[i] + road.nx[i] * o, levelAt(n, i) + by, road.z[i] + road.nz[i] * o];
          };
          for (let i = 0, j = 1; j < road.n; i = j++)
            if (Math.max(road.seam[n][i], road.seam[n][j]) < FREE)
              walks.facing(
                at(i, -CURB_HEIGHT - 0.1),
                at(j, -CURB_HEIGHT - 0.1),
                at(j, 0),
                at(i, 0),
                [road.nx[i] * side, 0, road.nz[i] * side],
                CURB,
                [road.s[i] * paver, 0, road.s[j] * paver, 0.05],
              );
        });
      structures.bridge(road, half, 0);
      return;
    }

    /* curbs and sidewalks */
    if (walk > 0 || edging) {
      const rise = walk > 0 ? CURB_HEIGHT : 0.08;
      const curbColor = walk > 0 ? CURB : rgb('#9a917f');
      [1, -1].forEach((side, n) => {
        const room = rooms[n];
        /** A point `offset` past the edge of the carriageway, or where the sidewalk ends before that. */
        const point = (i: number, offset: number, y: number): Vec3 => {
          const o = (half + Math.min(offset, room[i])) * side;
          return [road.x[i] + road.nx[i] * o, y, road.z[i] + road.nz[i] * o];
        };
        for (let i = 0; i + 1 < road.n; i++) {
          const j = i + 1;
          // Where the room runs out the sidewalk narrows to a point.
          if (!room[i] && !room[j]) continue;
          const [s0, s1] = [road.s[i] * paver, road.s[j] * paver];
          const inward: Vec3 = [-road.nx[i] * side, 0, -road.nz[i] * side];
          const top = (k: number) => road.y[k] + rise;
          const rim = (k: number) => levelAt(n, k) + rise;
          const strip = (o0: number, o1: number, to: typeof top, color: Rgb) =>
            walks.facing(
              point(i, o0, top(i)),
              point(j, o0, top(j)),
              point(j, o1, to(j)),
              point(i, o1, to(i)),
              [0, 1, 0],
              color,
              [s0, o0 * paver, s1, o1 * paver],
            );
          walks.facing(
            point(i, 0, road.y[i] - 0.05),
            point(j, 0, road.y[j] - 0.05),
            point(j, 0, top(j)),
            point(i, 0, top(i)),
            inward,
            curbColor,
            [s0, 0, s1, 0.05],
          );
          strip(0, curb, top, curbColor);
          const outer = Math.max(room[i], room[j]);
          if (walk > 0) strip(curb, outer, rim, PAVER);
          // Bridges have a beam along the edge, and a seam has the next sidewalk.
          if (
            raised(road, i) ||
            raised(road, j) ||
            Math.max(road.seam[n][i], road.seam[n][j]) < FREE
          )
            continue;
          walks.facing(
            point(i, outer, Math.min(road.ground[i], top(i)) - 0.5),
            point(j, outer, Math.min(road.ground[j], top(j)) - 0.5),
            point(j, outer, top(j)),
            point(i, outer, top(i)),
            [-inward[0], 0, -inward[2]],
            walk > 0 ? SKIRT : curbColor,
            [s0, 0, s1, 0.2],
          );
        }
        // Close the ends, which show where a street simply stops.
        for (const k of [0, road.n - 1]) {
          if (!room[k]) continue;
          const next = k === 0 ? 1 : k - 1;
          const toward: Vec3 = [road.x[k] - road.x[next], 0, road.z[k] - road.z[next]];
          const y = road.y[k];
          walks.facing(
            point(k, 0, y - 0.4),
            point(k, room[k], y - 0.4),
            point(k, room[k], y + rise),
            point(k, 0, y + rise),
            toward,
            walk > 0 ? SKIRT : curbColor,
          );
        }
      });
    }

    /* markings */
    if (paved && road.width >= 4.6 && road.length > 10) {
      const line = (s0: number, s1: number, o0: number, o1: number, color: Rgb) => {
        const steps = Math.max(1, Math.ceil((s1 - s0) / 2.5));
        const spots = Array.from({ length: steps + 1 }, (_, k) =>
          section(road, s0 + ((s1 - s0) * k) / steps),
        );
        // Nothing is painted where the pavement of the next street begins, nor a scrap in between.
        const fits = spots.map(
          ({ i }) =>
            o1 < Math.min(rims[0][i], rims[0][i + 1]) - 0.1 &&
            o0 > 0.1 - Math.min(rims[1][i], rims[1][i + 1]),
        );
        for (let k = 0; k < steps; k++) {
          const [a, b] = [spots[k], spots[k + 1]];
          if (!fits[k] || !fits[k + 1]) continue;
          if (steps > 1 && !fits[k - 1] && !fits[k + 2]) continue;
          const p = (q: typeof a, o: number): Vec3 => [q.x + q.nx * o, q.y + 0.014, q.z + q.nz * o];
          paint.facing(p(a, o0), p(a, o1), p(b, o1), p(b, o0), [0, 1, 0], color, [o0, s0, o1, s1]);
        }
      };
      const headCross = crossings.has(`${ribbon}:head`);
      const tailCross = crossings.has(`${ribbon}:tail`);
      const from = headCross ? 5.2 : 0.6;
      const to = road.length - (tailCross ? 5.2 : 0.6);
      const laneWidth = road.width / road.lanes;
      const dashes = (offset: number, color: Rgb) => {
        const count = Math.floor((to - from + 4) / 7);
        const slack = (to - from - (count * 7 - 4)) / 2;
        for (let k = 0; k < count; k++)
          line(from + slack + k * 7, from + slack + k * 7 + 3, offset - 0.06, offset + 0.06, color);
      };
      if (to - from > 3) {
        for (let k = 1; k < road.lanes; k++) {
          const offset = -half + k * laneWidth;
          const centre = !road.oneway && k === road.lanes / 2;
          if (!centre || road.lanes === 2) dashes(offset, WHITE);
          else
            for (const o of [-0.14, 0.14])
              line(from, to, offset + o - 0.055, offset + o + 0.055, centreLine);
        }
        if (road.width >= 8.5 || !walk)
          for (const o of [-1, 1])
            line(from, to, o * (half - 0.32) - 0.05, o * (half - 0.32) + 0.05, WHITE);
      }
      for (const [cross, head] of [
        [headCross, true],
        [tailCross, false],
      ] as const) {
        if (!cross) continue;
        const at = (s: number) => (head ? s : road.length - s);
        const bars = Math.floor((road.width - 0.5) / 1.05);
        for (let k = 0; k < bars; k++) {
          const o = -half + (road.width - (bars * 1.05 - 0.5)) / 2 + k * 1.05;
          line(Math.min(at(0.8), at(3.4)), Math.max(at(0.8), at(3.4)), o, o + 0.55, WHITE);
        }
        // Stop line across the lanes that arrive here.
        const arrivesRight = head === leftHand;
        const [o0, o1] = road.oneway
          ? head
            ? [0, 0]
            : [-half + 0.25, half - 0.25]
          : arrivesRight
            ? [0.15, half - 0.25]
            : [-half + 0.25, -0.15];
        if (o1 > o0) line(Math.min(at(4.2), at(4.6)), Math.max(at(4.2), at(4.6)), o0, o1, WHITE);
      }
    }

    /* bridges and walls */
    const rise = walk > 0 ? CURB_HEIGHT : 0;
    structures.bridge(road, half + (walk > 0 || edging ? curb + walk : 0), rise);
    structures.streetWalls(road, rise);

    /* lamps */
    if (paved && (walk > 0 || road.width > 4.5) && road.length > 14) {
      const count = Math.max(1, Math.floor((road.length - 9) / LAMP_SPACING) + 1);
      for (let k = 0; k < count && lamps.length < MAX_LAMPS; k++) {
        const s = road.length / 2 + (k - (count - 1) / 2) * LAMP_SPACING;
        const q = section(road, s);
        const turn = (k + ribbon) % 2;
        const post = (side: number): [number, number] => {
          const o = (half + (walk > 0 ? CURB_WIDTH + 0.3 : 0.35)) * side;
          return [q.x + q.nx * o, q.z + q.nz * o];
        };
        const side = [turn ? 1 : -1, turn ? -1 : 1].find((side) => {
          const n = side > 0 ? 0 : 1;
          const free = walk > 0 ? rooms[n][q.i] > 0 : road.seam[n][q.i] >= FREE;
          const [x, z] = post(side);
          return free && !walls(x, z).some((w) => Math.hypot(w.x - x, w.z - z) < LAMP_OFF_WALL);
        });
        if (!side) continue;
        const [x, z] = post(side);
        const y = q.y + (walk > 0 ? CURB_HEIGHT : 0);
        lamps.push({ x, y, z, rotation: Math.atan2(-q.nx * side, -q.nz * side) });
      }
    }
  });

  /* ---------------- junctions ---------------- */

  const floorUv = (x: number, z: number): [number, number] =>
    paved
      ? [x * asphalt, z * asphalt]
      : // Stay between the wheel ruts of the road texture.
        [0.5 + 0.12 * Math.sin(x * 0.9), z / 6.2];
  const tile = (ji: number, [x, z]: [number, number], edge = false) => {
    const [u, v] = floorUv(x, z);
    // Strictly below the ribbons, micro-staggered so two fills never z-fight.
    const y = surface.junctionAt(ji, x, z) - 0.012 - (ji % 5) * 0.003;
    lanes.push(0, 0, 0);
    return pavement.vertex([x, edge ? sloping(x, z, y) : y, z], [0, 1, 0], u, v, NEUTRAL);
  };
  (gen.junctions ?? []).forEach((j, ji) => {
    if (!j.ring || j.ring.length < 3) return;
    const centre = tile(ji, [j.x, j.z]);
    const ids = j.ring.map((p) => tile(ji, p));
    ids.forEach((id, k) => pavement.triangle(centre, id, ids[(k + 1) % ids.length]));
    if (paved) {
      const wider = j.ring.map(([x, z]) => {
        const by = 1 + (SHOULDER * 1.2) / (Math.hypot(x - j.x, z - j.z) || 1);
        return tile(ji, [j.x + (x - j.x) * by, j.z + (z - j.z) * by], true);
      });
      ids.forEach((id, k) => {
        const next = (k + 1) % ids.length;
        pavement.triangle(id, wider[k], ids[next]);
        pavement.triangle(ids[next], wider[k], wider[next]);
      });
    }
    const rim = surface.corners.filter((corner) => corner.junction === ji);
    if (rim.length)
      structures.soffit(
        j.x,
        j.z,
        (past) =>
          rim.map(({ from, curve, room }) =>
            curve(Math.max(rimOf(surface.profiles[from.ribbon]), ...room) + past),
          ),
        (x, z) => surface.junctionAt(ji, x, z),
      );
  });

  for (const corner of surface.corners) {
    const a = surface.profiles[corner.from.ribbon];
    const b = surface.profiles[corner.to.ribbon];
    const j = gen.junctions[corner.junction];
    const edge = corner.curve(0);
    if (corner.outward) {
      const centre = tile(corner.junction, [j.x, j.z]);
      const ids = edge.map((p) => tile(corner.junction, p));
      for (let k = 0; k + 1 < ids.length; k++)
        flat(pavement, [[j.x, j.z], edge[k], edge[k + 1]], [centre, ids[k], ids[k + 1]]);
    }
    const walk = Math.min(walkOf(a), walkOf(b));
    // Pavement that is wider than its carriageway narrows down on the way around.
    const [spillA, spillB] = [corner.from, corner.to].map(
      ({ ribbon, head, side }) => spills.get(`${ribbon}:${head}:${side}`) ?? 0,
    );
    const spill = edge.map((_, k) => {
      const t = (2 * k) / (edge.length - 1);
      return Math.max(spillA * Math.min(1, 2 - t), spillB * Math.min(1, t));
    });
    if (paved && spillA + spillB > 0) {
      const rims = [edge, spill.map((by, k) => corner.curve(by)[k])];
      const [near, far] = rims.map((rim, r) => rim.map((p) => tile(corner.junction, p, r > 0)));
      for (let k = 0; k + 1 < edge.length; k++) {
        const [[p, q], [r, s]] = rims.map((rim) => [rim[k], rim[k + 1]]);
        flat(pavement, [p, q, r], [near[k], near[k + 1], far[k]]);
        flat(pavement, [q, r, s], [near[k + 1], far[k], far[k + 1]]);
      }
    }
    // Next to another street or path there is no edge to fall off.
    const joined = [corner.from, corner.to].some(({ ribbon, head, side }) => {
      const road = surface.profiles[ribbon];
      return road.seam[side > 0 ? 0 : 1][head ? 0 : road.n - 1] < FREE;
    });
    if (corner.room.every(Boolean) && !joined) {
      const rim = Math.min(rimOf(a), rimOf(b));
      const reach = spill.map((by) => Math.max(by, rim));
      const brink = reach.map((by, k) => {
        const [x, z] = corner.curve(by)[k];
        return surface.junctionAt(corner.junction, x, z);
      });
      structures.corner(
        (k, o, by) => {
          const [x, z] = corner.curve(reach[k] + o)[k];
          return [x, brink[k] + by, z];
        },
        edge.length,
        walk > 0 ? CURB_HEIGHT : 0,
      );
    }
    if (!(walk > 0) && !edging) continue;
    const rise = walk > 0 ? CURB_HEIGHT : 0.08;
    const curb = walk > 0 ? CURB_WIDTH : 0.32;
    const color = walk > 0 ? CURB : rgb('#9a917f');
    const [from, to] = corner.room.map((room) => Math.min(room, curb + walk));
    if (!from || !to) continue;
    /** Points along the corner, `offset` out or where the sidewalk ends before that. */
    const line = (offset: number) =>
      edge.map((_, k) => {
        const room = lerp(from, to, k / (edge.length - 1));
        return corner.curve(Math.min(offset, room))[k];
      });
    const [inner, outer, beyond] = [line(curb), line(curb + walk), corner.curve(1)];
    const y = ([x, z]: [number, number]) => surface.junctionAt(corner.junction, x, z);
    const lifted = (p: [number, number], by: number): Vec3 => [p[0], y(p) + by, p[1]];
    let s = 0;
    for (let k = 0; k + 1 < edge.length; k++) {
      const step = Math.hypot(edge[k + 1][0] - edge[k][0], edge[k + 1][1] - edge[k][1]);
      const [s0, s1] = [s * paver, (s + step) * paver];
      s += step;
      const toward: Vec3 = [edge[k][0] - beyond[k][0], 0, edge[k][1] - beyond[k][1]];
      walks.facing(
        lifted(edge[k], -0.1),
        lifted(edge[k + 1], -0.1),
        lifted(edge[k + 1], rise),
        lifted(edge[k], rise),
        toward,
        color,
        [s0, 0, s1, 0.05],
      );
      walks.facing(
        lifted(edge[k], rise),
        lifted(edge[k + 1], rise),
        lifted(inner[k + 1], rise),
        lifted(inner[k], rise),
        [0, 1, 0],
        color,
        [s0, 0, s1, 0.05],
      );
      if (!(walk > 0)) continue;
      const quad = [inner[k], inner[k + 1], outer[k + 1], outer[k]];
      const [p, q, r, t] = quad;
      const v = quad.map((at) =>
        walks.vertex(lifted(at, rise), [0, 1, 0], at[0] * paver, at[1] * paver, PAVER),
      );
      flat(walks, [p, q, r], [v[0], v[1], v[2]]);
      flat(walks, [p, r, t], [v[0], v[2], v[3]]);
      walks.facing(
        lifted(outer[k], -0.5),
        lifted(outer[k + 1], -0.5),
        lifted(outer[k + 1], rise),
        lifted(outer[k], rise),
        [-toward[0], 0, -toward[2]],
        SKIRT,
        [s0, 0, s1, 0.2],
      );
    }
  }

  if (world.water.enabled) structures.quays();

  const built = (mesh: MeshBuilder) => (mesh.empty ? null : mesh.build());
  const pavementGeometry = built(pavement);
  pavementGeometry?.setAttribute('aLane', new THREE.Float32BufferAttribute(lanes, 3));
  return {
    pavement: pavementGeometry,
    walks: built(walks),
    masonry: built(masonry),
    paint: built(paint),
    structure: built(structure),
    lamps,
  };
}
