import * as THREE from 'three';
import { MeshBuilder, rgb, type Rgb, type Vec3 } from './mesh-builder';

/** Shapes of cars and people, cut into the parts that traffic.tsx moves. */

const PAINT = rgb('#ffffff');
const GLASS = rgb('#1b2226');
const TRIM = rgb('#1d1f21');
const TYRE = rgb('#17181a');
const RIM = rgb('#a5a9ac');
const HEAD = rgb('#fff1d8');
/** The dark red of an unlit lens. */
const TAIL = rgb('#8c110d');

export const KINDS = ['car', 'van', 'bus'] as const;
export const WHEEL_RADIUS = [0.33, 0.37, 0.48];

/** Draws something and marks all its vertices with the same values. */
class Parts {
  readonly m = new MeshBuilder({ surface: true });
  private marks: number[] = [];
  private at = 0;

  add(mark: number[], draw: (m: MeshBuilder) => void) {
    draw(this.m);
    for (; this.at < this.m.size; this.at++) this.marks.push(...mark);
  }

  build(name: string, size: number): THREE.BufferGeometry {
    const g = this.m.build();
    g.setAttribute(name, new THREE.Float32BufferAttribute(this.marks, size));
    return g;
  }
}

/* ------------------------------------------------------------------ */
/* Vehicles                                                            */
/* ------------------------------------------------------------------ */

/** One slice through a car body: distance along it, half width, underside, shoulder. */
type Slice = [z: number, half: number, low: number, high: number];

/** A smooth painted shell with an arch cut over every axle. Returns its ribs, tail to nose. */
function hull(m: MeshBuilder, slices: Slice[], axles: number[], r: number): Vec3[][] {
  const arch = r * 1.17;
  const along = slices.map(([z]) => z);
  for (const a of axles)
    for (const t of [-1, -0.98, -0.85, -0.55, 0, 0.55, 0.85, 0.98, 1]) along.push(a + t * arch);
  along.sort((a, b) => a - b);
  const rings = along.map((z): Vec3[] => {
    const i = Math.max(
      1,
      slices.findIndex((s) => s[0] >= z - 1e-6),
    );
    const [a, b] = [slices[i - 1], slices[i]];
    const t = (z - a[0]) / (b[0] - a[0]);
    const [half, floor, high] = [1, 2, 3].map((k) => a[k] + (b[k] - a[k]) * t);
    const over = Math.min(...axles.map((axle) => Math.abs(z - axle) / arch));
    const low = over < 0.999 ? Math.max(floor, r + Math.sqrt(1 - over * over) * arch) : floor;
    const side = [
      [0.84, 0],
      [0.96, 0.07],
      [1, 0.3],
      [1, 0.58],
      [0.97, 0.86],
      [0.9, 0.97],
      [0.72, 1.02],
    ].map(([w, h]): Vec3 => [w * half, low + (high - low) * h, z]);
    return [...side, ...side.map(([x, y]): Vec3 => [-x, y, z]).reverse()];
  });
  m.material(0.24, 0.35, 0, 1);
  m.loft(rings, PAINT);
  // What shows past the wheels.
  m.material(0.9);
  const [tail, nose] = [slices[0], slices[slices.length - 1]];
  const width = Math.max(...slices.map((s) => s[1]));
  m.box(0, r * 0.55, 0, width * 1.5, r * 1.75, nose[0] - tail[0] - 0.7, TRIM);
  return rings;
}

/** A lamp let into both sides of the shell: its skin from one rib to the next, between two heights. */
function inlay(m: MeshBuilder, [from, to]: Vec3[][], low: number, high: number, color: Rgb) {
  const end = Math.sign(from[0][2]);
  for (const left of [true, false])
    for (let k = low; k < high; k++) {
      const at = (rib: Vec3[], i: number): Vec3 => {
        const [x, y, z] = rib[left ? i : rib.length - 1 - i];
        return [x * 1.008, y, z + end * 0.008];
      };
      m.facing(
        at(from, k),
        at(to, k),
        at(to, k + 1),
        at(from, k + 1),
        [left ? 1 : -1, 0, end],
        color,
      );
    }
}

interface Cabin {
  /** Foot and top of windscreen and rear window, measured along the car. */
  front: number;
  screen: number;
  rear: number;
  tail: number;
  base: number;
  roof: number;
  half: number;
  /** Width at the roof as a share of the width at the shoulders. */
  taper: number;
  /** Posts between the side windows. */
  posts: number[];
}

/** Glass all round, a painted roof on top, and the pillars that carry it. */
function cabin(m: MeshBuilder, c: Cabin) {
  /** Outline at a height, 0 at the shoulders and 1 at the roof, with rounded corners. */
  const outline = (t: number, grow = 0): Vec3[] => {
    const x = c.half * (1 + (c.taper - 1) * t * t) + grow;
    const z1 = c.front + (c.screen - c.front) * t + grow;
    const z0 = c.tail + (c.rear - c.tail) * t - grow;
    const y = c.base + (c.roof - c.base) * t;
    const r = 0.16;
    const right: [number, number][] = [
      [x, z1 - r * 1.6],
      [x - r * 0.12, z1 - r * 0.6],
      [x - r * 0.75, z1],
      [x * 0.35, z1 + 0.05],
    ];
    const back: [number, number][] = [
      [x * 0.35, z0 - 0.03],
      [x - r * 0.75, z0],
      [x - r * 0.12, z0 + r * 0.6],
      [x, z0 + r * 1.6],
    ];
    const ring = [...back.map(([a, b]) => [a, b]), ...right];
    // Counter-clockwise from above: back along the left side, forward along the right.
    return [
      ...ring.map(([a, b]): Vec3 => [a, y, b]).reverse(),
      ...ring.map(([a, b]): Vec3 => [-a, y, b]),
    ];
  };
  m.material(0.06, 0.5);
  m.loft(
    [0, 0.35, 0.7, 0.97].map((t) => outline(t)),
    GLASS,
  );
  m.material(0.24, 0.35, 0, 1);
  const roof = outline(1, 0.012);
  const inner = (k: number, y: number) =>
    roof.map(([x, , z]): Vec3 => {
      const middle = (c.screen + c.rear) / 2;
      return [x * k, c.roof + y, middle + (z - middle) * k];
    });
  m.loft([outline(0.93, 0.016), roof, inner(0.93, 0.03), inner(0.6, 0.045)], PAINT);
  // Pillars stand just outside the glass.
  const post = (points: Vec3[][]) => {
    for (let i = 0; i + 1 < points.length; i++) {
      const [[a, b], [d, e]] = [points[i], points[i + 1]];
      m.facing(a, b, e, d, [a[0], 0.3, a[2] - (c.front + c.tail) / 2], PAINT);
    }
  };
  const heights = [0, 0.35, 0.7, 0.97];
  const n = outline(0).length;
  for (const k of [1, 6, 9, 14])
    post(
      heights.map((t) => [outline(t, 0.008)[k], outline(t, 0.008)[(k + (k % 2 ? 1 : n - 1)) % n]]),
    );
  m.material(0.5);
  for (const z of c.posts)
    for (const s of [-1, 1])
      for (let i = 0; i + 1 < heights.length; i++) {
        const x = (t: number) => s * (c.half * (1 + (c.taper - 1) * t * t) + 0.006);
        const y = (t: number) => c.base + (c.roof - c.base) * t;
        const [t0, t1] = [heights[i], heights[i + 1]];
        m.facing(
          [x(t0), y(t0), z - 0.045],
          [x(t0), y(t0), z + 0.045],
          [x(t1), y(t1), z + 0.045],
          [x(t1), y(t1), z - 0.045],
          [s, 0, 0],
          TRIM,
        );
      }
}

/** Five spokes in front of a brake disc, around a hub at the origin of x. */
function wheel(m: MeshBuilder, x: number, z: number, r: number) {
  const out = Math.sign(x);
  const point = (t: number, k: number, dx: number): Vec3 => [
    x + dx * out,
    r + Math.sin(t) * r * k,
    z + Math.cos(t) * r * k,
  ];
  const band = (a: number, b: number, [k0, x0]: number[], [k1, x1]: number[], color: Rgb) =>
    m.facing(
      point(a, k0, x0),
      point(b, k0, x0),
      point(b, k1, x1),
      point(a, k1, x1),
      [
        out * (Math.abs(k0 - k1) + 1e-3),
        Math.sin((a + b) / 2) * Math.abs(x0 - x1),
        Math.cos((a + b) / 2) * Math.abs(x0 - x1),
      ],
      color,
    );
  const segments = 20;
  for (let i = 0; i < segments; i++) {
    const [a, b] = [(i / segments) * Math.PI * 2, ((i + 1) / segments) * Math.PI * 2];
    m.material(0.92);
    band(a, b, [1, -0.1], [1, 0.075], TYRE);
    band(a, b, [1, 0.075], [0.94, 0.1], TYRE);
    band(a, b, [0.94, 0.1], [0.68, 0.095], TYRE);
    m.material(0.28, 0.85);
    band(a, b, [0.68, 0.095], [0.62, 0.08], RIM);
    const spoke = i % 4 < 2;
    const shade = spoke ? 1 : 0.22;
    band(
      a,
      b,
      [0.62, spoke ? 0.08 : 0.02],
      [0.05, spoke ? 0.06 : 0.02],
      [RIM[0] * shade, RIM[1] * shade, RIM[2] * shade],
    );
  }
}

/**
 * `aPart` holds the hub a vertex turns about, and what it belongs to: 0 the
 * body, 1 a wheel, 2 a wheel that steers, 3 a brake light.
 */
export function vehicle(kind: (typeof KINDS)[number]): THREE.BufferGeometry {
  const parts = new Parts();
  const r = WHEEL_RADIUS[KINDS.indexOf(kind)];
  const body = (draw: (m: MeshBuilder) => void) => parts.add([0, 0, 0, 0], draw);
  const wheels = (x: number, [rear, front]: number[]) => {
    for (const s of [-x, x])
      for (const z of [rear, front])
        parts.add([s, r, z, z === front ? 2 : 1], (m) => wheel(m, s, z, r));
  };
  /** Headlights and brake lights at two heights of the shell's profile, a grille and number plates. */
  const lights = (ribs: Vec3[][], head: number, brake: number) => {
    const last = ribs.length - 1;
    body((m) => {
      m.material(0.1, 0, 7);
      for (const r of [last - 2, last - 1]) inlay(m, [ribs[r], ribs[r + 1]], head, head + 1, HEAD);
      const [nose, low] = [ribs[last][0][2], ribs[last][head][1]];
      m.material(0.6);
      m.box(0, low - 0.15, nose, ribs[last][2][0] * 1.7, 0.14, 0.03, TRIM);
      m.material(0.5);
      m.box(0, low - 0.13, nose + 0.02, 0.5, 0.11, 0.02, rgb('#d8d8d2'));
      m.box(0, ribs[0][2][1], ribs[0][0][2] - 0.01, 0.5, 0.11, 0.02, rgb('#d8d8d2'));
    });
    parts.add([0, 0, 0, 3], (m) => {
      // Below zero: they shine, but without the halo of a street lamp.
      m.material(0.2, 0, -7.4);
      for (const r of [0, 1]) inlay(m, [ribs[r], ribs[r + 1]], brake, brake + 1, TAIL);
    });
  };
  let ribs: Vec3[][] = [];
  const mirrors = (x: number, y: number, z: number) =>
    body((m) => {
      m.material(0.24, 0.35, 0, 1);
      for (const s of [-1, 1]) m.box(s * x, y, z, 0.17, 0.12, 0.09, PAINT);
    });

  if (kind === 'car') {
    const axles = [-1.33, 1.36];
    body((m) => {
      ribs = hull(
        m,
        [
          [-2.22, 0.6, 0.44, 0.8],
          [-2.16, 0.82, 0.34, 0.93],
          [-1.9, 0.89, 0.24, 0.98],
          [-1.2, 0.905, 0.2, 0.98],
          [0.2, 0.91, 0.19, 0.95],
          [1.05, 0.905, 0.19, 0.93],
          [1.7, 0.88, 0.22, 0.86],
          [2.02, 0.82, 0.28, 0.76],
          [2.16, 0.72, 0.34, 0.68],
          [2.22, 0.58, 0.4, 0.6],
        ],
        axles,
        r,
      );
      cabin(m, {
        front: 1.1,
        screen: 0.3,
        rear: -1.0,
        tail: -1.78,
        base: 0.92,
        roof: 1.42,
        half: 0.8,
        taper: 0.76,
        posts: [-0.28],
      });
    });
    lights(ribs, 3, 3);
    mirrors(0.93, 0.95, 0.72);
    wheels(0.8, axles);
  } else if (kind === 'van') {
    const axles = [-1.55, 1.72];
    body((m) => {
      ribs = hull(
        m,
        [
          [-2.64, 0.74, 0.44, 1.12],
          [-2.57, 0.95, 0.3, 1.16],
          [-2.4, 0.975, 0.28, 1.16],
          [0.6, 0.98, 0.26, 1.14],
          [1.8, 0.96, 0.26, 1.06],
          [2.34, 0.9, 0.32, 0.96],
          [2.56, 0.8, 0.38, 0.84],
          [2.64, 0.64, 0.46, 0.72],
        ],
        axles,
        r,
      );
      cabin(m, {
        front: 1.95,
        screen: 1.1,
        rear: -2.4,
        tail: -2.55,
        base: 1.08,
        roof: 1.95,
        half: 0.9,
        taper: 0.86,
        posts: [-1.35, -0.1],
      });
    });
    lights(ribs, 3, 3);
    mirrors(1.06, 1.14, 1.45);
    wheels(0.86, axles);
  } else {
    const axles = [-3.1, 3.3];
    body((m) => {
      const [tail, nose] = [-5.24, 5.24];
      ribs = hull(
        m,
        [
          [tail, 0.98, 0.4, 1.36],
          [tail + 0.08, 1.2, 0.33, 1.4],
          [tail + 0.24, 1.24, 0.32, 1.4],
          [nose - 0.3, 1.24, 0.32, 1.4],
          [nose - 0.08, 1.18, 0.33, 1.4],
          [nose, 0.94, 0.4, 1.34],
        ],
        axles,
        r,
      );
      cabin(m, {
        front: nose - 0.05,
        screen: nose - 0.2,
        rear: tail + 0.1,
        tail: tail + 0.04,
        base: 1.36,
        roof: 2.86,
        half: 1.22,
        taper: 0.97,
        posts: [-4.1, -2.65, -1.2, 0.25, 1.7, 3.15, 4.3],
      });
      m.material(0.5, 0.3);
      m.box(0, 2.88, -1, 1.7, 0.24, 3.4, rgb('#d9dbdb'));
      m.material(0.4, 0, -2.2);
      m.box(0, 2.5, nose - 0.1, 1.6, 0.26, 0.05, rgb('#ffb23e'), '+z');
    });
    lights(ribs, 2, 3);
    mirrors(1.38, 2.0, 5.1);
    wheels(1.13, axles);
  }
  return parts.build('aPart', 4);
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

/** Upright rounded part: height, half width, half depth and how far forward it sits. */
type Girth = [y: number, x: number, z: number, ahead?: number];

function trunk(m: MeshBuilder, girths: Girth[], color: Rgb, sides = 8) {
  m.loft(
    girths.map(([y, x, z, ahead = 0]) =>
      Array.from({ length: sides }, (_, k): Vec3 => {
        const a = (k / sides) * Math.PI * 2;
        return [Math.cos(a) * x, y, ahead - Math.sin(a) * z];
      }),
    ),
    color,
  );
}

/**
 * Someone out for a walk, every part drawn around the joint it hangs from.
 * `aBone` names the part (0 trunk and head, 1 thigh, 2 shin, 3 foot, 4 upper
 * arm, 5 forearm), its side (1 left, -1 right), and what it shows: 0 what the
 * instance color dyes, 1 trousers, 2 skin, 3 hair.
 */
export function person(): THREE.BufferGeometry {
  const parts = new Parts();
  const cloth = rgb('#3b4048');
  const skin = rgb('#a97755');
  const hair = rgb('#2b2019');
  parts.add([0, 0, 1], (m) => {
    m.material(0.9);
    trunk(
      m,
      [
        [-0.1, 0.1, 0.08],
        [-0.05, 0.15, 0.105],
        [0.06, 0.152, 0.106],
      ],
      cloth,
    );
  });
  parts.add([0, 0, 0], (m) => {
    m.material(0.88, 0, 0, 1);
    trunk(
      m,
      [
        [-0.01, 0.17, 0.124],
        [0.16, 0.144, 0.104],
        [0.32, 0.165, 0.118, 0.006],
        [0.43, 0.182, 0.118, 0.004],
        [0.505, 0.178, 0.096],
        [0.545, 0.12, 0.075, -0.004],
        [0.57, 0.066, 0.06, -0.004],
      ],
      PAINT,
      10,
    );
  });
  parts.add([0, 0, 2], (m) => {
    m.material(0.6);
    trunk(
      m,
      [
        [0.55, 0.05, 0.052],
        [0.63, 0.047, 0.05, 0.004],
      ],
      skin,
      7,
    );
    trunk(
      m,
      [
        [0.605, 0.04, 0.046, 0.032],
        [0.635, 0.062, 0.08, 0.016],
        [0.7, 0.074, 0.094, 0.01],
        [0.76, 0.073, 0.092, 0.004],
        [0.815, 0.052, 0.068],
      ],
      skin,
    );
  });
  parts.add([0, 0, 3], (m) => {
    m.material(0.95);
    trunk(
      m,
      [
        [0.655, 0.066, 0.045, -0.048],
        [0.76, 0.08, 0.06, -0.044],
      ],
      hair,
      7,
    );
    trunk(
      m,
      [
        [0.745, 0.079, 0.1, -0.008],
        [0.79, 0.078, 0.098, -0.008],
        [0.83, 0.055, 0.072, -0.01],
        [0.848, 0.02, 0.03, -0.01],
      ],
      hair,
    );
  });
  for (const s of [-1, 1]) {
    parts.add([1, s, 1], (m) => {
      m.material(0.9);
      trunk(
        m,
        [
          [-0.455, 0.054, 0.06],
          [-0.3, 0.063, 0.07],
          [-0.1, 0.078, 0.088],
          [0.04, 0.074, 0.088],
        ],
        cloth,
        7,
      );
    });
    parts.add([2, s, 1], (m) => {
      m.material(0.9);
      trunk(
        m,
        [
          [-0.43, 0.052, 0.06, -0.004],
          [-0.2, 0.055, 0.062, -0.008],
          [0.03, 0.05, 0.056],
        ],
        cloth,
        7,
      );
    });
    parts.add([3, s, 0], (m) => {
      m.material(0.7);
      // Heel to toe, with the sole eight centimetres under the ankle.
      const shoe: [number, number, number][] = [
        [-0.075, 0.026, -0.03],
        [-0.055, 0.037, -0.005],
        [0.03, 0.04, -0.004],
        [0.1, 0.045, -0.032],
        [0.165, 0.038, -0.046],
        [0.19, 0.02, -0.055],
      ];
      m.loft(
        shoe.map(([z, w, top]) =>
          Array.from({ length: 8 }, (_, k): Vec3 => {
            const a = (k / 8 + 1 / 16) * Math.PI * 2;
            const square = (v: number) => Math.sign(v) * Math.min(1, Math.abs(v) * 1.08);
            return [
              square(Math.cos(a)) * w,
              (top - 0.08) / 2 + (square(Math.sin(a)) * (top + 0.08)) / 2,
              z,
            ];
          }),
        ),
        rgb('#1c1b1a'),
      );
    });
    parts.add([4, s, 0], (m) => {
      m.material(0.88, 0, 0, 1);
      trunk(
        m,
        [
          [-0.3, 0.036, 0.039],
          [-0.12, 0.044, 0.048],
          [0, 0.05, 0.053],
          [0.04, 0.026, 0.03],
        ],
        PAINT,
        7,
      );
    });
    parts.add([5, s, 0], (m) => {
      m.material(0.88, 0, 0, 1);
      trunk(
        m,
        [
          [-0.23, 0.029, 0.031],
          [-0.08, 0.036, 0.039],
          [0.02, 0.035, 0.038],
        ],
        PAINT,
        7,
      );
    });
    parts.add([5, s, 2], (m) => {
      m.material(0.6);
      trunk(
        m,
        [
          [-0.33, 0.012, 0.022, 0.006],
          [-0.28, 0.019, 0.038, 0.004],
          [-0.22, 0.02, 0.026],
        ],
        skin,
        6,
      );
    });
  }
  return parts.build('aBone', 3);
}

/** How the parts of a person hang together, for `position` and `normal` alike. */
export const GAIT_GLSL = /* glsl */ `
attribute vec3 aBone;
attribute vec4 aLeft; attribute vec4 aRight; // each sole: aside, up, ahead, and how far its toes point down
attribute vec2 aGait; // how far through the stride, and what sets this person apart
vec3 atlasSwing(vec3 v, float a) { // hanging limbs swing ahead
  return vec3(v.x, v.y * cos(a) + v.z * sin(a), v.z * cos(a) - v.y * sin(a));
}
vec3 atlasTwist(vec3 v, float a) {
  return vec3(v.x * cos(a) + v.z * sin(a), v.y, v.z * cos(a) - v.x * sin(a));
}
void atlasPose(inout vec3 p, inout vec3 n) {
  float part = aBone.x;
  float side = aBone.y;
  float t = aGait.x * 6.28319;
  // Hips are highest over the standing leg, and lean its way.
  float over = t - 1.885;
  vec3 hips = vec3(0.016 * cos(over), 0.925 + 0.02 * cos(2.0 * over), 0.0);
  if (part > 0.5 && part < 3.5) {
    vec4 foot = side > 0.0 ? aLeft : aRight;
    // Rolls over the ball of the foot, or over the heel as it strikes.
    float ball = foot.w > 0.0 ? 0.13 : -0.05;
    vec3 ankle = foot.xyz + vec3(0.0, 0.0, ball) + atlasSwing(vec3(0.0, 0.08, -ball), -foot.w);
    vec3 hip = hips + vec3(side * 0.085, 0.0, side * 0.035 * cos(t));
    // Thigh and shin are 44 cm each, so the knee follows from how far the foot is.
    vec3 leg = ankle - hip;
    float line = atan(leg.z, -leg.y);
    float fold = acos(clamp(length(leg.yz) / 0.88, 0.3, 0.999));
    if (part < 1.5) {
      p.x += leg.x * -p.y / 0.88;
      p = hip + atlasSwing(p, line + fold);
      n = atlasSwing(n, line + fold);
    } else if (part < 2.5) {
      p.x += leg.x * (0.5 - p.y / 0.88);
      p = hip + atlasSwing(vec3(0.0, -0.44, 0.0), line + fold) + atlasSwing(p, line - fold);
      n = atlasSwing(n, line - fold);
    } else {
      p = ankle + atlasSwing(p, -foot.w);
      n = atlasSwing(n, -foot.w);
    }
    return;
  }
  // Shoulders answer the hips a little late, and the arms follow the shoulders.
  float late = t - 0.62;
  float shoulders = 0.1 * cos(late);
  if (part > 3.5) {
    float swing = -0.4 * side * cos(late) + 0.03;
    float elbow = swing + 0.24 + 0.4 * max(-side * cos(late - 0.3), 0.0);
    vec3 joint = hips + atlasTwist(vec3(side * 0.2, 0.485, 0.0), shoulders) + vec3(0.0, 0.0, 0.022);
    if (part > 4.5) joint += atlasSwing(vec3(0.0, -0.285, 0.0), swing);
    float bend = part > 4.5 ? elbow : swing;
    p = joint + atlasSwing(p, bend);
    n = atlasSwing(n, bend);
    return;
  }
  float twist = p.y > 0.56 ? 0.0 : mix(-0.08 * cos(t), shoulders, smoothstep(0.02, 0.46, p.y));
  float lean = 0.045 * p.y; // into the walk
  p = hips + atlasTwist(p, twist) + vec3(0.0, 0.0, lean);
  n = atlasTwist(n, twist);
}
`;

/** Wheels turn and steer about their hubs while the body rides on its springs. */
export const RIDE_GLSL = /* glsl */ `
attribute vec4 aPart;
attribute vec4 aDrive; // turn of the wheels, steering, speed, braking
attribute vec2 aLean; // nose down, left side up
void atlasRide(inout vec3 p, inout vec3 n) {
  bool wheel = aPart.w > 0.5 && aPart.w < 2.5;
  vec3 pivot = wheel ? aPart.xyz : vec3(0.0, 0.36, 0.0);
  float pitch = wheel ? aDrive.x : aLean.x;
  mat3 turn = mat3(1.0, 0.0, 0.0, 0.0, cos(pitch), sin(pitch), 0.0, -sin(pitch), cos(pitch));
  float a = wheel ? (aPart.w > 1.5 ? aDrive.y : 0.0) : aLean.y;
  mat3 other = wheel
    ? mat3(cos(a), 0.0, -sin(a), 0.0, 1.0, 0.0, sin(a), 0.0, cos(a))
    : mat3(cos(a), sin(a), 0.0, -sin(a), cos(a), 0.0, 0.0, 0.0, 1.0);
  p = pivot + other * (turn * (p - pivot));
  n = other * (turn * n);
}
`;
