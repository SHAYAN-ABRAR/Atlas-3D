import * as THREE from 'three';
import { UNPAVED_STYLES } from '@/lib/worldgen/city';
import { CURB_WIDTH, SIDEWALK_WIDTH } from '@/lib/worldgen/grading';
import { roadSurface, type RoadProfile } from '@/lib/worldgen/road-profile';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { MeshBuilder, rgb, type Rgb, type Vec3 } from './mesh-builder';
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
  /** Curbs, sidewalks and footpaths. */
  walks: THREE.BufferGeometry | null;
  paint: THREE.BufferGeometry | null;
  /** Bridge and flyover structure. */
  structure: THREE.BufferGeometry | null;
  lamps: Lamp[];
}

const CURB_HEIGHT = 0.15;
/** Concrete apron hanging below the deck edge along elevated spans. */
const SKIRT = 1.05;
const PARAPET = 0.85;
const PARAPET_T = 0.22;
/** Distance between bridge piers along a span. */
const PIER_SPACING = 13;
const LAMP_SPACING = 27;
const MAX_LAMPS = 700;

const WHITE = rgb('#dcdad2');
const YELLOW = rgb('#d3a640');
const CURB = rgb('#d8d6cf');
const PAVER = rgb('#c3bfb6');
const NEUTRAL = rgb('#ffffff');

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
  return { x: at(road.x), y: at(road.y), z: at(road.z), nx: at(road.nx), nz: at(road.nz) };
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
  const paint = new MeshBuilder();
  const structure = new MeshBuilder({ surface: true });
  const lamps: Lamp[] = [];
  const asphalt = 1 / SURFACE_METERS.asphalt;
  const paver = 1 / SURFACE_METERS.sidewalk;
  const concrete = rgb(
    {
      modern: '#a3a6a8',
      cyberpunk: '#565c68',
      industrial: '#8d8983',
      japanese: '#a3a6a8',
      medieval: '#7c6e5c',
      nordic: '#7a7362',
    }[world.city.style],
  );

  /** Raised walkway width beside a street; 0 when it has none. */
  const walkOf = (road: RoadProfile) =>
    paved && sidewalks && !road.foot ? (road.walk ?? SIDEWALK_WIDTH) : 0;
  /** Unpaved streets get a low stone edging instead. */
  const edging = !paved && sidewalks;

  /* ---------------- streets ---------------- */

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
    const target = road.foot && paved ? walks : pavement;
    const first: number[] = [];
    for (let i = 0; i < road.n; i++) {
      const left: Vec3 = [road.x[i] - road.nx[i] * half, road.y[i], road.z[i] - road.nz[i] * half];
      const right: Vec3 = [road.x[i] + road.nx[i] * half, road.y[i], road.z[i] + road.nz[i] * half];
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
        : road.foot
          ? [0, road.width * paver, road.s[i] * paver]
          : [-half * asphalt, half * asphalt, road.s[i] * asphalt];
      first.push(target.vertex(left, normal, ul, v, color));
      target.vertex(right, normal, ur, v, color);
      if (target === pavement)
        lanes.push(-half, road.width / road.lanes, half, road.width / road.lanes);
    }
    for (let i = 0; i + 1 < road.n; i++) {
      const a = first[i];
      target.triangle(a, a + 1, a + 2);
      target.triangle(a + 1, a + 3, a + 2);
    }
    if (road.foot) return;

    /* curbs and sidewalks */
    const walk = walkOf(road);
    if (walk > 0 || edging) {
      const rise = walk > 0 ? CURB_HEIGHT : 0.08;
      const curb = walk > 0 ? CURB_WIDTH : 0.32;
      const curbColor = walk > 0 ? CURB : rgb('#9a917f');
      for (const side of [1, -1]) {
        const limits = side > 0 ? road.limitRight : road.limitLeft;
        const point = (i: number, offset: number, y: number): Vec3 => {
          const o = Math.min(offset, limits[i]) * side;
          return [road.x[i] + road.nx[i] * o, y, road.z[i] + road.nz[i] * o];
        };
        for (let i = 0; i + 1 < road.n; i++) {
          const j = i + 1;
          const [s0, s1] = [road.s[i] * paver, road.s[j] * paver];
          const inward: Vec3 = [-road.nx[i] * side, 0, -road.nz[i] * side];
          const top = (k: number) => road.y[k] + rise;
          const strip = (o0: number, o1: number, color: Rgb) =>
            walks.facing(
              point(i, o0, top(i)),
              point(j, o0, top(j)),
              point(j, o1, top(j)),
              point(i, o1, top(i)),
              [0, 1, 0],
              color,
              [s0, o0 * paver, s1, o1 * paver],
            );
          walks.facing(
            point(i, half, road.y[i] - 0.05),
            point(j, half, road.y[j] - 0.05),
            point(j, half, top(j)),
            point(i, half, top(i)),
            inward,
            curbColor,
            [s0, 0, s1, 0.05],
          );
          strip(half, half + curb, curbColor);
          if (walk > 0) strip(half + curb, half + curb + walk, PAVER);
          const outer = half + curb + walk;
          walks.facing(
            point(i, outer, Math.min(road.ground[i], top(i)) - 0.5),
            point(j, outer, Math.min(road.ground[j], top(j)) - 0.5),
            point(j, outer, top(j)),
            point(i, outer, top(i)),
            [-inward[0], 0, -inward[2]],
            curbColor,
            [s0, 0, s1, 0.2],
          );
        }
        // Close the ends, which show where a street simply stops.
        for (const k of [0, road.n - 1]) {
          const next = k === 0 ? 1 : k - 1;
          const toward: Vec3 = [road.x[k] - road.x[next], 0, road.z[k] - road.z[next]];
          const y = road.y[k];
          walks.facing(
            point(k, half, y - 0.4),
            point(k, half + curb + walk, y - 0.4),
            point(k, half + curb + walk, y + rise),
            point(k, half, y + rise),
            toward,
            curbColor,
          );
        }
      }
    }

    /* markings */
    if (paved && road.width >= 4.6) {
      const line = (s0: number, s1: number, o0: number, o1: number, color: Rgb) => {
        const steps = Math.max(1, Math.ceil((s1 - s0) / 2.5));
        for (let k = 0; k < steps; k++) {
          const a = section(road, s0 + ((s1 - s0) * k) / steps);
          const b = section(road, s0 + ((s1 - s0) * (k + 1)) / steps);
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
              line(from, to, offset + o - 0.055, offset + o + 0.055, YELLOW);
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

    /* bridges */
    const outer = half + (walk > 0 ? CURB_WIDTH + walk : edging ? 0.32 : 0);
    const raised = (i: number) => road.y[i] - road.ground[i] > 0.42;
    let sincePier = PIER_SPACING * 0.5; // first pier lands mid-span, not at the shore
    structure.material(0.9, 0.02);
    for (let i = 0; i + 1 < road.n; i++) {
      const j = i + 1;
      if (!raised(i) || !raised(j)) {
        sincePier = PIER_SPACING * 0.5;
        continue;
      }
      const top = CURB_HEIGHT * (walk > 0 ? 1 : 0);
      for (const side of [1, -1]) {
        const p = (k: number, o: number, y: number): Vec3 => [
          road.x[k] + road.nx[k] * o * side,
          road.y[k] + y,
          road.z[k] + road.nz[k] * o * side,
        ];
        const out: Vec3 = [road.nx[i] * side, 0, road.nz[i] * side];
        const into: Vec3 = [-out[0], 0, -out[2]];
        const t = outer + PARAPET_T;
        structure.facing(
          p(i, t, -SKIRT),
          p(j, t, -SKIRT),
          p(j, t, PARAPET + top),
          p(i, t, PARAPET + top),
          out,
          concrete,
        );
        structure.facing(
          p(i, outer, PARAPET + top),
          p(j, outer, PARAPET + top),
          p(j, t, PARAPET + top),
          p(i, t, PARAPET + top),
          [0, 1, 0],
          concrete,
        );
        structure.facing(
          p(i, outer, 0),
          p(j, outer, 0),
          p(j, outer, PARAPET + top),
          p(i, outer, PARAPET + top),
          into,
          concrete,
        );
      }
      const under = (k: number, o: number): Vec3 => [
        road.x[k] + road.nx[k] * o,
        road.y[k] - SKIRT,
        road.z[k] + road.nz[k] * o,
      ];
      const w = outer + PARAPET_T;
      structure.facing(under(i, -w), under(j, -w), under(j, w), under(i, w), [0, -1, 0], concrete);
      // Piers march down the span, but only where there is real depth.
      sincePier += road.s[j] - road.s[i];
      const high = road.y[i] - road.ground[i];
      if (sincePier >= (high > 4 ? 24 : PIER_SPACING) && high > 1.1) {
        sincePier = 0;
        const angle = Math.atan2(-(road.z[j] - road.z[i]), road.x[j] - road.x[i]);
        const across = Math.min(3.4, Math.max(1.4, road.width * 0.5));
        const foot = road.ground[i] - 0.6;
        structure.frame(road.x[i], foot, road.z[i], angle);
        structure.box(0, 0, 0, 1.1, high + 0.6 - SKIRT, across, concrete, '+x-x+z-z');
        structure.box(
          0,
          high + 0.6 - SKIRT - 0.7,
          0,
          1.5,
          0.75,
          Math.min(outer * 2 - 0.6, across * 2.2),
          concrete,
        );
        structure.frame(0, 0, 0);
      }
    }

    /* lamps */
    if (paved && (walk > 0 || road.width > 9) && road.length > 14) {
      const count = Math.max(1, Math.floor((road.length - 9) / LAMP_SPACING) + 1);
      for (let k = 0; k < count && lamps.length < MAX_LAMPS; k++) {
        const s = road.length / 2 + (k - (count - 1) / 2) * LAMP_SPACING;
        const q = section(road, s);
        const side = (k + ribbon) % 2 ? 1 : -1;
        const o = (half + (walk > 0 ? CURB_WIDTH + 0.3 : 0.5)) * side;
        lamps.push({
          x: q.x + q.nx * o,
          y: q.y + (walk > 0 ? CURB_HEIGHT : 0),
          z: q.z + q.nz * o,
          rotation: Math.atan2(-q.nx * side, -q.nz * side),
        });
      }
    }
  });

  /* ---------------- junctions ---------------- */

  const floorUv = (x: number, z: number): [number, number] =>
    paved
      ? [x * asphalt, z * asphalt]
      : // Stay between the wheel ruts of the road texture.
        [0.5 + 0.12 * Math.sin(x * 0.9), z / 6.2];
  const floor = (ji: number, points: [number, number][], cx: number, cz: number) => {
    // Strictly below the ribbons, micro-staggered so two fills never z-fight.
    const lift = -0.012 - (ji % 5) * 0.003;
    const vertex = (x: number, z: number) => {
      const [u, v] = floorUv(x, z);
      lanes.push(0, 0);
      return pavement.vertex([x, surface.junctionAt(ji, x, z) + lift, z], [0, 1, 0], u, v, NEUTRAL);
    };
    const centre = vertex(cx, cz);
    const ids = points.map(([x, z]) => vertex(x, z));
    return { centre, ids };
  };
  (gen.junctions ?? []).forEach((j, ji) => {
    if (!j.ring || j.ring.length < 3) return;
    const { centre, ids } = floor(ji, j.ring, j.x, j.z);
    ids.forEach((id, k) => pavement.triangle(centre, id, ids[(k + 1) % ids.length]));
  });

  for (const corner of surface.corners) {
    const a = surface.profiles[corner.from.ribbon];
    const b = surface.profiles[corner.to.ribbon];
    const j = gen.junctions[corner.junction];
    const edge = corner.curve(0);
    if (corner.outward) {
      const { centre, ids } = floor(corner.junction, edge, j.x, j.z);
      for (let k = 0; k + 1 < ids.length; k++) {
        const [p, q] = [edge[k], edge[k + 1]];
        const up = (q[1] - j.z) * (p[0] - j.x) - (q[0] - j.x) * (p[1] - j.z) < 0;
        pavement.triangle(centre, ids[up ? k : k + 1], ids[up ? k + 1 : k]);
      }
    }
    const walk = Math.min(walkOf(a), walkOf(b));
    if (!(walk > 0) && !edging) continue;
    const rise = walk > 0 ? CURB_HEIGHT : 0.08;
    const curb = walk > 0 ? CURB_WIDTH : 0.32;
    const color = walk > 0 ? CURB : rgb('#9a917f');
    const inner = corner.curve(curb);
    const outer = corner.curve(curb + walk);
    const y = ([x, z]: [number, number]) => surface.junctionAt(corner.junction, x, z);
    const lifted = (p: [number, number], by: number): Vec3 => [p[0], y(p) + by, p[1]];
    let s = 0;
    for (let k = 0; k + 1 < edge.length; k++) {
      const step = Math.hypot(edge[k + 1][0] - edge[k][0], edge[k + 1][1] - edge[k][1]);
      const [s0, s1] = [s * paver, (s + step) * paver];
      s += step;
      const toward: Vec3 = [edge[k][0] - inner[k][0], 0, edge[k][1] - inner[k][1]];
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
      const flat = (p: [number, number]) => [p[0] * paver, p[1] * paver] as const;
      const quad = [inner[k], inner[k + 1], outer[k + 1], outer[k]];
      const v = quad.map((p) => walks.vertex(lifted(p, rise), [0, 1, 0], ...flat(p), PAVER));
      const [p, q, r] = quad;
      const up = (q[1] - p[1]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[1] - p[1]) > 0;
      walks.triangle(v[0], v[up ? 1 : 2], v[up ? 2 : 1]);
      walks.triangle(v[0], v[up ? 2 : 3], v[up ? 3 : 2]);
      walks.facing(
        lifted(outer[k], -0.6),
        lifted(outer[k + 1], -0.6),
        lifted(outer[k + 1], rise),
        lifted(outer[k], rise),
        [-toward[0], 0, -toward[2]],
        color,
        [s0, 0, s1, 0.2],
      );
    }
  }

  const built = (mesh: MeshBuilder) => (mesh.empty ? null : mesh.build());
  const pavementGeometry = built(pavement);
  pavementGeometry?.setAttribute('aLane', new THREE.Float32BufferAttribute(lanes, 2));
  return {
    pavement: pavementGeometry,
    walks: built(walks),
    paint: built(paint),
    structure: built(structure),
    lamps,
  };
}
