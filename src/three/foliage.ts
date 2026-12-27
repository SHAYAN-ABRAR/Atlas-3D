import * as THREE from 'three';
import { mulberry32, type Rng } from '@/lib/rng';
import { WIND_GLSL, after, bindWind, lamplit, patch, rimLight, translucent } from './shaders';
import type { BarkKind, LeafKind, PbrTextures } from './textures';

/**
 * Trees grown from a trunk: branches split and taper, and sprigs of leaves sit
 * on the twigs that carry them. Each species comes in a few shapes and three
 * levels of detail that share one silhouette.
 */

export type Species = 'oak' | 'birch' | 'pine' | 'spruce' | 'palm' | 'scrub';

export interface TreeModel {
  species: Species;
  bark: BarkKind;
  leaf: LeafKind;
  /** Bark tint over the texture. */
  barkColor: string;
  /** Near, middle and far geometry. */
  levels: { wood: THREE.BufferGeometry; leaves: THREE.BufferGeometry }[];
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Collects tapered limbs and leaf sprigs for one tree. */
class Grower {
  private wood = {
    position: [] as number[],
    normal: [] as number[],
    uv: [] as number[],
    sway: [] as number[],
    index: [] as number[],
  };
  private leaf = {
    position: [] as number[],
    normal: [] as number[],
    uv: [] as number[],
    color: [] as number[],
    sway: [] as number[],
    index: [] as number[],
  };

  constructor(readonly rng: Rng) {}

  /** A limb through `path`, tapering from r0 to r1. `sides` controls roundness. */
  limb(path: THREE.Vector3[], r0: number, r1: number, sides: number, flare = 0) {
    const w = this.wood;
    const first = w.position.length / 3;
    let along = 0;
    const up = V(0, 1, 0);
    const side = V(0, 0, 0);
    const other = V(0, 0, 0);
    const dir = V(0, 0, 0);
    path.forEach((p, i) => {
      const t = i / (path.length - 1);
      dir.subVectors(path[Math.min(path.length - 1, i + 1)], path[Math.max(0, i - 1)]).normalize();
      side.crossVectors(Math.abs(dir.y) > 0.95 ? V(1, 0, 0) : up, dir).normalize();
      other.crossVectors(dir, side);
      const r = r0 + (r1 - r0) * t + (flare && i === 0 ? flare : 0);
      if (i) along += p.distanceTo(path[i - 1]);
      for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        const n = V(0, 0, 0).addScaledVector(side, Math.cos(a)).addScaledVector(other, Math.sin(a));
        w.position.push(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r);
        w.normal.push(n.x, n.y, n.z);
        w.uv.push((k / sides) * Math.max(1, Math.round(r0 * 7)), along * 0.42);
        w.sway.push(0);
      }
    });
    const ring = sides + 1;
    for (let i = 0; i + 1 < path.length; i++)
      for (let k = 0; k < sides; k++) {
        const a = first + i * ring + k;
        w.index.push(a, a + 1, a + ring, a + 1, a + ring + 1, a + ring);
      }
  }

  /**
   * A leaf card. Its normals point away from the crown's centre instead of off
   * the card, so the crown is lit as one soft volume.
   */
  card(
    base: THREE.Vector3,
    along: THREE.Vector3,
    across: THREE.Vector3,
    crown: THREE.Vector3,
    reach: number,
    shade = 1,
    bend = 0,
  ) {
    const l = this.leaf;
    const first = l.position.length / 3;
    const segments = bend ? 3 : 1;
    const phase = this.rng();
    const tone = 0.86 + this.rng() * 0.28;
    const warm = (this.rng() - 0.5) * 0.12;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      for (const s of [-0.5, 0.5]) {
        const p = base.clone().addScaledVector(along, t).addScaledVector(across, s);
        p.y -= bend * t * t;
        const n = p.clone().sub(crown);
        const depth = Math.min(1, n.length() / reach);
        n.normalize()
          .multiplyScalar(0.8)
          .add(V(0, 0.45, 0))
          .normalize();
        l.position.push(p.x, p.y, p.z);
        l.normal.push(n.x, n.y, n.z);
        l.uv.push(s + 0.5, t);
        // Inner and lower leaves sit in the crown's own shade.
        const light = shade * tone * (0.42 + 0.58 * depth) * (0.8 + 0.2 * Math.max(0, n.y));
        l.color.push(light * (1 + warm), light, light * (1 - warm));
        l.sway.push(phase + 0.001 + t * 10);
      }
    }
    for (let i = 0; i < segments; i++) {
      const a = first + i * 2;
      l.index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  /** A few crossed cards around one twig end. */
  sprig(
    at: THREE.Vector3,
    dir: THREE.Vector3,
    size: number,
    crown: THREE.Vector3,
    reach: number,
    cards: number,
  ) {
    const { rng } = this;
    const turn = rng() * Math.PI;
    for (let i = 0; i < cards; i++) {
      const spread = V(rng() - 0.5, rng() * 0.7 - 0.15, rng() - 0.5).multiplyScalar(1.1);
      const along = dir.clone().add(spread).normalize().multiplyScalar(size);
      const a = turn + (i / cards) * Math.PI;
      const across = V(Math.cos(a), 0.25 * (rng() - 0.5), Math.sin(a));
      across
        .addScaledVector(along, -across.dot(along) / along.lengthSq())
        .normalize()
        .multiplyScalar(size);
      this.card(at.clone().addScaledVector(along, -0.32), along, across, crown, reach);
    }
  }

  build() {
    const make = (d: typeof this.wood & { color?: number[] }) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(d.position, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(d.normal, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(d.uv, 2));
      if (d.color) g.setAttribute('color', new THREE.Float32BufferAttribute(d.color, 3));
      g.setAttribute('aSway', new THREE.Float32BufferAttribute(d.sway, 1));
      g.setIndex(d.index);
      return g;
    };
    return { wood: make(this.wood), leaves: make(this.leaf) };
  }
}

interface Habit {
  height: number;
  trunk: number;
  /** Lowest branch as a share of the height. */
  clear: number;
  branches: number;
  /** Branch length as a share of the height. */
  spread: number;
  /** Upward tilt of branches: 0 level, 1 vertical. */
  lift: number;
  sprig: number;
}

/** Spreading broadleaf crown. */
function broadleaf(seed: number, habit: Habit, level: number) {
  const g = new Grower(mulberry32(seed));
  const { rng } = g;
  const { height, trunk, clear, spread, lift } = habit;
  const lean = V((rng() - 0.5) * 0.5, 0, (rng() - 0.5) * 0.5);
  const spine: THREE.Vector3[] = [];
  const steps = level === 0 ? 7 : 3;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    spine.push(
      V(
        lean.x * t * t + Math.sin(t * 5 + seed) * 0.09,
        height * 0.86 * t - 0.25 * (1 - t),
        lean.z * t * t + Math.cos(t * 4 + seed) * 0.09,
      ),
    );
  }
  const spineAt = (t: number) => {
    const x = Math.min(steps - 1e-4, t * steps);
    const i = Math.floor(x);
    return spine[i].clone().lerp(spine[i + 1], x - i);
  };
  g.limb(spine, trunk, trunk * 0.22, [9, 5, 3][level], trunk * 0.55);

  const reach = height * spread;
  const crown = V(lean.x * 0.6, height * (clear * 0.45 + 0.5), lean.z * 0.6);
  const extent = Math.max(reach, height * (1 - clear) * 0.56);
  const count = level === 0 ? habit.branches : level === 1 ? Math.ceil(habit.branches * 0.7) : 5;
  const sprigs: [THREE.Vector3, THREE.Vector3][] = [];
  for (let i = 0; i < count; i++) {
    const t = clear + (0.98 - clear) * ((i + 0.5) / count);
    const a = i * 2.39996 + seed;
    const start = spineAt(t);
    // Crowns are widest a third of the way up.
    const shape = Math.sin(Math.PI * Math.min(1, 0.22 + 0.78 * ((t - clear) / (1 - clear)))) ** 0.7;
    const length = reach * (0.5 + 0.5 * shape) * (0.82 + rng() * 0.36);
    const up = lift + (t - clear) * 0.7;
    const dir = V(Math.cos(a), up, Math.sin(a)).normalize();
    const mid = start
      .clone()
      .addScaledVector(dir, length * 0.5)
      .add(V(0, -length * 0.05, 0));
    const end = start
      .clone()
      .addScaledVector(dir, length)
      .add(V(0, length * 0.1, 0));
    if (level < 2)
      g.limb([start, mid, end], trunk * (0.42 - t * 0.22), trunk * 0.06, level === 0 ? 5 : 3);
    sprigs.push([end, dir]);
    if (level < 2) sprigs.push([mid.clone().addScaledVector(dir, length * 0.22), dir]);
    if (level === 0) {
      for (let k = 0; k < 3; k++) {
        const from = start.clone().lerp(end, 0.42 + k * 0.2);
        const b = a + (k % 2 ? 1 : -1) * (0.7 + rng() * 0.6);
        const twig = V(Math.cos(b), up * 0.8 + rng() * 0.5, Math.sin(b)).normalize();
        const tip = from.clone().addScaledVector(twig, length * (0.34 + rng() * 0.2));
        g.limb([from, tip], trunk * 0.1, trunk * 0.03, 3);
        sprigs.push([tip, twig]);
      }
    }
  }
  sprigs.push([spineAt(1).add(V(0, height * 0.05, 0)), V(0, 1, 0)]);
  const size = habit.sprig * [1, 1.55, 2.5][level];
  for (const [at, dir] of sprigs)
    g.sprig(at, dir, size * (0.85 + rng() * 0.35), crown, extent, [3, 3, 2][level]);
  return g.build();
}

/** Whorls of drooping sprays around a straight leader. */
function conifer(seed: number, height: number, radius: number, droop: number, level: number) {
  const g = new Grower(mulberry32(seed));
  const { rng } = g;
  const trunk = height * 0.018;
  g.limb(
    [V(0, -0.25, 0), V(0.03, height * 0.5, 0.02), V(0, height * 0.97, 0)],
    trunk,
    trunk * 0.1,
    [8, 5, 3][level],
    trunk * 0.5,
  );
  const whorls = [19, 11, 6][level];
  const arms = [6, 5, 4][level];
  for (let i = 0; i < whorls; i++) {
    const t = i / (whorls - 1);
    const y = height * (0.11 + 0.85 * t);
    const r = radius * (1 - t) ** 0.82 + height * 0.03;
    for (let k = 0; k < arms; k++) {
      // Branches leave the trunk a little above and below their whorl, so tiers never line up.
      const a = (k / arms) * Math.PI * 2 + i * 1.13 + (rng() - 0.5) * 0.5;
      const from = V(0, y + (rng() - 0.5) * height * 0.045, 0);
      const length = r * (0.72 + rng() * 0.42);
      const along = V(Math.cos(a), 0.1 + t * 0.75, Math.sin(a))
        .normalize()
        .multiplyScalar(length);
      const bend = length * droop * (1 - t * 0.7);
      const crown = V(0, from.y - r * 0.5, 0);
      const wide = length * [0.62, 0.9, 1.5][level];
      const light = 0.84 + t * 0.24;
      const flat = V(-Math.sin(a), 0, Math.cos(a));
      if (level < 2 && length > 0.7) {
        const tip = from.clone().addScaledVector(along, 0.8);
        const elbow = from.clone().addScaledVector(along, 0.45);
        elbow.y -= bend * 0.2;
        tip.y -= bend * 0.64;
        g.limb([from, elbow, tip], trunk * 0.24 * (1 - t * 0.5), trunk * 0.05, 3);
      }
      // Two sprays, folded like a shallow roof over the branch, give it body.
      const folds = level === 2 ? [0] : [-0.42, 0.42];
      for (const fold of folds) {
        const across = flat
          .clone()
          .add(V(0, fold, 0))
          .normalize()
          .multiplyScalar(wide);
        const out = along.clone().multiplyScalar(folds.length > 1 && fold > 0 ? 0.88 : 1);
        g.card(from, out, across, crown, r * 1.12, light, bend);
      }
    }
  }
  // The leader: one upright spray closes the tip.
  for (const a of [0, Math.PI / 2])
    g.card(
      V(0, height * 0.88, 0),
      V(0, height * 0.14, 0),
      V(Math.cos(a), 0, Math.sin(a)).multiplyScalar(height * 0.08),
      V(0, height * 0.7, 0),
      height * 0.2,
      1.08,
    );
  return g.build();
}

/** Curved, ringed trunk with a fountain of fronds. */
function palm(seed: number, height: number, level: number) {
  const g = new Grower(mulberry32(seed));
  const { rng } = g;
  const lean = 0.5 + rng() * 0.9;
  const a = rng() * 6.28;
  const steps = [8, 4, 2][level];
  const path = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return V(Math.cos(a) * lean * t * t, height * t - 0.25 * (1 - t), Math.sin(a) * lean * t * t);
  });
  g.limb(path, 0.2, 0.12, [9, 6, 3][level], 0.12);
  const top = path[steps];
  const fronds = [22, 14, 8][level];
  for (let i = 0; i < fronds; i++) {
    const b = i * 2.39996;
    const tier = i / fronds;
    const length = 2.5 + rng() * 0.7;
    const out = V(Math.cos(b), 1.05 - tier * 1.15, Math.sin(b))
      .normalize()
      .multiplyScalar(length);
    const across = V(-Math.sin(b), 0, Math.cos(b)).multiplyScalar(length * [0.42, 0.5, 0.8][level]);
    g.card(
      top,
      out,
      across,
      V(top.x, top.y - 1.4, top.z),
      2.6,
      0.86 + (1 - tier) * 0.24,
      length * (0.5 + tier * 0.45),
    );
  }
  return g.build();
}

const model = (
  species: Species,
  bark: BarkKind,
  leaf: LeafKind,
  barkColor: string,
  grow: (level: number) => { wood: THREE.BufferGeometry; leaves: THREE.BufferGeometry },
): TreeModel => ({ species, bark, leaf, barkColor, levels: [0, 1, 2].map(grow) });

/** The shapes a planting style draws from: conifers first, or palms in a warm country, broadleaf second. */
export function growSpecies(
  style: 'mixed' | 'pine' | 'oak' | 'palm' | 'sparse',
  warm = false,
): [TreeModel[], TreeModel[]] {
  const oak = (seed: number, height: number) =>
    model('oak', 'furrowed', 'broad', '#8d7a66', (level) =>
      broadleaf(
        seed,
        { height, trunk: 0.24, clear: 0.27, branches: 11, spread: 0.42, lift: 0.42, sprig: 1.35 },
        level,
      ),
    );
  const birch = (seed: number) =>
    model('birch', 'furrowed', 'broad', '#c9c4b8', (level) =>
      broadleaf(
        seed,
        {
          height: 7.6,
          trunk: 0.14,
          clear: 0.24,
          branches: 12,
          spread: 0.26,
          lift: 0.75,
          sprig: 1.05,
        },
        level,
      ),
    );
  const scrub = (seed: number) =>
    model('scrub', 'furrowed', 'broad', '#8a765c', (level) =>
      broadleaf(
        seed,
        { height: 4.4, trunk: 0.15, clear: 0.3, branches: 9, spread: 0.52, lift: 0.3, sprig: 0.95 },
        level,
      ),
    );
  const spruce = (seed: number) =>
    model('spruce', 'plated', 'needle', '#8d8176', (level) => conifer(seed, 9.6, 2.2, 0.34, level));
  const pine = (seed: number) =>
    model('pine', 'plated', 'needle', '#a88f7a', (level) => conifer(seed, 8.4, 2.5, 0.14, level));
  const palms = (seed: number, height: number) =>
    model('palm', 'ringed', 'frond', '#b5a184', (level) => palm(seed, height, level));
  switch (style) {
    case 'pine':
      return [[spruce(3), pine(8), spruce(21)], [birch(5)]];
    case 'oak':
      return [[spruce(3)], [oak(2, 6.8), oak(9, 7.6), oak(17, 6.1)]];
    case 'palm':
      return [[palms(4, 6.8)], [palms(4, 6.8), palms(11, 8.2), palms(23, 5.6)]];
    case 'sparse':
      return [[pine(8)], [scrub(6), scrub(13)]];
    default:
      return [
        warm ? [palms(4, 6.8), palms(11, 8.2)] : [spruce(3), pine(8)],
        [oak(2, 6.8), birch(5), oak(9, 7.4)],
      ];
  }
}

/* ------------------------------------------------------------------ */
/* Wind                                                                */
/* ------------------------------------------------------------------ */

const SWAY = /* glsl */ `
  #ifdef USE_INSTANCING
    vec3 root = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  #else
    vec3 root = vec3(0.0);
  #endif
  float gust = atlasGust(root.xz);
  float reach = max(0.0, transformed.y);
  // Trunks lean with the square of their height, so the base stays planted.
  vec2 lean = uWind.xy * gust * reach * reach * 0.0026;
  float tip = floor(aSway) * 0.1;
  float phase = fract(aSway) * 6.2831;
  // Leaves tremble at their free end, each on its own beat, harder in a gust.
  float tremble = tip * (0.25 + gust) * 0.075;
  vec3 flutter = vec3(
    sin(uTime * 3.1 + phase + root.x),
    sin(uTime * 4.3 + phase * 1.7),
    cos(uTime * 2.7 + phase + root.z)) * tremble;
  vec3 push = vec3(lean.x, 0.0, lean.y);
  #ifdef USE_INSTANCING
    // Instances are turned; the wind is not.
    push = push * mat3(instanceMatrix) / dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz);
  #endif
  transformed += push + flutter;
  vCrown = vec2(gust, reach);
  #ifdef USE_INSTANCING
    vCrown.y *= length(instanceMatrix[1].xyz);
  #endif`;

/** Lets a tree material (or its shadow) bend in the shared wind. */
export function swaying<T extends THREE.Material>(material: T): T {
  return patch(material, 'sway', (shader) => {
    bindWind(shader);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aSway;
        varying vec2 vCrown; // the gust blowing here, and the height above the roots
        ${WIND_GLSL}`,
      )
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${SWAY}`);
  });
}

const CROWN = '#define ATLAS_ABOVE vCrown.y\nvarying vec2 vCrown;';

/** Bark, lit by the street's lamps. */
export function barkMaterial(color: string, bark: PbrTextures): THREE.MeshStandardMaterial {
  return patch(
    swaying(
      new THREE.MeshStandardMaterial({
        color,
        map: bark.map,
        normalMap: bark.normal,
        aoMap: bark.orm,
        roughnessMap: bark.orm,
      }),
    ),
    'bark',
    (shader) => {
      shader.fragmentShader = after(shader.fragmentShader, 'common', CROWN);
      lamplit(shader);
    },
  );
}

/** Leaves let sunlight through, pale when the wind turns them, and keep their shape far away. */
export function leafMaterial(texture: THREE.Texture): THREE.MeshStandardMaterial {
  return patch(
    swaying(
      new THREE.MeshStandardMaterial({
        map: texture,
        vertexColors: true,
        alphaTest: 0.42,
        side: THREE.DoubleSide,
        roughness: 0.78,
        metalness: 0,
        envMapIntensity: 0.55,
      }),
    ),
    'leaf',
    (shader) => {
      shader.fragmentShader = after(shader.fragmentShader, 'common', CROWN);
      lamplit(shader);
      translucent(shader);
      rimLight(shader, '0.08');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          /* glsl */ `#include <color_fragment>
          // A gust shows the paler undersides of leaves; calm crowns stay deep and cool.
          diffuseColor.rgb *= mix(vec3(0.88, 0.92, 0.94), vec3(1.2, 1.15, 1.02), smoothstep(0.05, 1.0, vCrown.x));`,
        )
        .replace(
          '#include <alphatest_fragment>',
          /* glsl */ `
          // Averaged-down texture levels thin leaves out; give the coverage back.
          vec2 texel = vMapUv * 256.0;
          float detail = max(0.0, 0.5 * log2(max(dot(dFdx(texel), dFdx(texel)), dot(dFdy(texel), dFdy(texel)))));
          diffuseColor.a *= 1.0 + detail * 0.32;
          #include <alphatest_fragment>`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
          // Cards are seen from both sides, but the crown's shading must not flip.
          normal = normalize(vNormal);`,
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          // The far side of a crown, seen through its gaps, does not shine. And a leaf
          // mirrors its neighbors more than the sky, or whole crowns would turn blue.
          float sheen = smoothstep(-0.1, 0.6, dot(normal, normalize(vViewPosition)));
          reflectedLight.indirectSpecular *= sheen * 0.3;
          reflectedLight.directSpecular *= sheen;`,
        );
    },
  );
}
