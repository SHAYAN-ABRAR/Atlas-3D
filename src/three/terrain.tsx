'use client';

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { groundColors } from '@/lib/terrain-color';
import { splitCell } from '@/lib/worldgen/cuts';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { NOISE_GLSL, RIPPLES_GLSL, bindWind, lamplit, patch, rimLight, scene } from './shaders';
import { SURFACE_METERS, createSurface, disposeTextures, waterRipples } from './textures';

/** The surrounding land, and the water on it, reach this many world widths from the centre. */
export const APRON_REACH = 3.2;
const APRON_CELLS = 84;

/** How deep the ground lies under water; below zero on dry land. */
const depthAt = (gen: GeneratedWorld, world: WorldState, x: number, y: number, z: number) =>
  world.water.enabled ? Math.max(-3, gen.waterAt(x, z) - y) : -3;

/** The world itself: one vertex per heightfield sample, and more where a wall cuts the ground. */
function coreGeometry(gen: GeneratedWorld, world: WorldState): THREE.BufferGeometry {
  const { size, res, heights, cuts } = gen;
  const colors = groundColors(gen, world);
  const cell = size / (res - 1);
  const splits = new Map<number, NonNullable<ReturnType<typeof splitCell>>>();
  for (let k = 0; cuts.size && k < res * (res - 1); k++) {
    const split = k % res < res - 1 && splitCell(cuts, res, k);
    if (split) splits.set(k, split);
  }
  const count = heights.length + cuts.size * 2 + splits.size * 4;
  const position = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const rgb = new Float32Array(count * 3);
  const rock = new Float32Array(count);
  /** Paved ground, and sand. */
  const paved = new Float32Array(count * 2);
  const depth = new Float32Array(count);
  /** Colored like the sample `like`. */
  const put = (i: number, gx: number, gz: number, y: number, like: number) => {
    const [x, z] = [gx * cell - size / 2, gz * cell - size / 2];
    position.set([x, y, z], i * 3);
    uv.set([x / SURFACE_METERS.grass, z / SURFACE_METERS.grass], i * 2);
    rgb.set(colors.rgb.subarray(like * 3, like * 3 + 3), i * 3);
    rock[i] = colors.rock[like];
    paved[i * 2] = gen.paved?.[like] ?? 0;
    paved[i * 2 + 1] = gen.sand?.[like] ?? 0;
    depth[i] = depthAt(gen, world, x, y, z);
  };
  for (let i = 0; i < heights.length; i++) put(i, i % res, Math.floor(i / res), heights[i], i);
  const onEdge = new Map<number, number>();
  let next = heights.length;
  cuts.forEach(({ t, high, low, up }, key) => {
    const k = key >> 1;
    const other = k + (key & 1 ? res : 1);
    const [gx, gz] = [(k % res) + (key & 1 ? 0 : t), Math.floor(k / res) + (key & 1 ? t : 0)];
    onEdge.set(key, next);
    put(next++, gx, gz, high, up ? k : other);
    put(next++, gx, gz, low, up ? other : k);
  });
  const index: number[] = [];
  for (let k = 0; k < res * (res - 1); k++) {
    if (k % res === res - 1) continue;
    const split = splits.get(k);
    if (!split) {
      index.push(k, k + res, k + 1, k + res, k + res + 1, k + 1);
      continue;
    }
    [split.high, split.low].forEach((part, isLow) => {
      const ids = part.map((i) => (i < 0 ? onEdge.get(~i)! + isLow : i));
      for (let n = 1; n + 1 < ids.length; n++) index.push(ids[0], ids[n], ids[n + 1]);
    });
    // Bare earth between the two, behind whatever wall is built there.
    const [from, to] = [split.high[split.high.length - 1], split.high[0]].map((i) =>
      onEdge.get(~i)!,
    );
    index.push(next, next + 1, next + 2, next, next + 2, next + 3);
    for (const i of [from + 1, to + 1, to, from]) {
      for (const [values, n] of [
        [position, 3],
        [uv, 2],
        [rgb, 3],
      ] as const)
        values.copyWithin(next * n, i * n, (i + 1) * n);
      rock[next] = 1;
      depth[next++] = depth[i];
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  geo.setAttribute('aRock', new THREE.BufferAttribute(rock, 1));
  geo.setAttribute('aPaved', new THREE.BufferAttribute(paved, 2));
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Land beyond the map, at a fraction of the detail. Without it the world would
 * end in a cliff; with it, haze takes over long before the ground does.
 */
function apronGeometry(gen: GeneratedWorld, world: WorldState): THREE.BufferGeometry {
  const { size } = gen;
  const half = size / 2;
  const reach = size * APRON_REACH;
  const { rgb, open } = groundColors(gen, world);
  const { res } = gen;
  // Cells grow with distance, and one ring lands exactly on the map's edge.
  const inner = Math.round(APRON_CELLS * 0.3);
  const lines: number[] = [];
  for (let i = -APRON_CELLS / 2; i <= APRON_CELLS / 2; i++) {
    const a = Math.abs(i);
    const s = Math.sign(i);
    if (a <= inner / 2) lines.push((i / (inner / 2)) * half);
    else {
      const t = (a - inner / 2) / (APRON_CELLS / 2 - inner / 2);
      lines.push(s * (half + (reach - half) * t ** 1.9));
    }
  }
  const n = lines.length;
  const position = new Float32Array(n * n * 3);
  const uv = new Float32Array(n * n * 2);
  const color = new Float32Array(n * n * 3);
  const paved = new Float32Array(n * n * 2);
  const depth = new Float32Array(n * n);
  const average = open.toArray();
  // Nothing is known about the land around a real place, so it goes pale and plain.
  if (gen.geo) {
    const grey = (average[0] + average[1] + average[2]) / 3;
    for (let c = 0; c < 3; c++) average[c] = grey * 1.12 + (average[c] - grey) * 0.35;
  }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const x = lines[i];
      const z = lines[j];
      const edge = Math.max(Math.abs(x), Math.abs(z)) <= half + 1e-3;
      const y = edge ? gen.heightAt(x, z) : gen.apronAt(x, z);
      // Hidden just under the map, flush with its border.
      const inside = Math.max(Math.abs(x), Math.abs(z)) < half - 1e-3;
      position.set([x, inside ? y - 14 : y, z], k * 3);
      uv.set([x / SURFACE_METERS.grass, z / SURFACE_METERS.grass], k * 2);
      depth[k] = depthAt(gen, world, x, y, z);
      const cx = Math.round(((Math.min(half, Math.max(-half, x)) + half) / size) * (res - 1));
      const cz = Math.round(((Math.min(half, Math.max(-half, z)) + half) / size) * (res - 1));
      const from = (cz * res + cx) * 3;
      const away = Math.min(1, (Math.max(Math.abs(x), Math.abs(z)) - half) / (size * 0.35));
      paved[k * 2 + 1] = (gen.sand?.[from / 3] ?? 0) * (1 - Math.max(0, away));
      const wet = y < gen.waterAt(x, z);
      for (let c = 0; c < 3; c++)
        color[k * 3 + c] = wet
          ? rgb[from + c]
          : rgb[from + c] + (average[c] - rgb[from + c]) * Math.max(0, away);
    }
  // The map itself is left out, but the first row of cells inside its border
  // dives under it: the two meshes have different spacing, and cracks would show.
  const land: number[] = [];
  const skirt: number[] = [];
  for (let j = 0; j + 1 < n; j++)
    for (let i = 0; i + 1 < n; i++) {
      const inside = [lines[i], lines[i + 1], lines[j], lines[j + 1]].every(
        (v) => Math.abs(v) < half - 1e-3,
      );
      if (inside) continue;
      const a = j * n + i;
      const middle =
        Math.max(Math.abs(lines[i] + lines[i + 1]), Math.abs(lines[j] + lines[j + 1])) / 2;
      (middle < half ? skirt : land).push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geo.setAttribute('aRock', new THREE.BufferAttribute(new Float32Array(n * n), 1));
  geo.setAttribute('aPaved', new THREE.BufferAttribute(paved, 2));
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
  // The dive must not tilt the light on the border, so it joins afterwards.
  geo.setIndex(land);
  geo.computeVertexNormals();
  geo.setIndex(land.concat(skirt));
  const normal = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < normal.count; i++) if (normal.getY(i) === 0) normal.setXYZ(i, 0, 1, 0);
  return geo;
}

export function Terrain({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const core = useMemo(
    () => coreGeometry(gen, world),
    // Only these parts of the world change the ground.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gen, world.terrain.style, world.terrain.amplitude, world.seed, world.water.enabled],
  );
  const apron = useMemo(
    () => apronGeometry(gen, world),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gen, world.terrain.style, world.terrain.amplitude, world.seed, world.water.enabled],
  );
  useEffect(() => () => core.dispose(), [core]);
  useEffect(() => () => apron.dispose(), [apron]);

  const surface = useMemo(() => {
    const grass = createSurface('grass');
    const rock = createSurface('rock');
    const grit = createSurface('asphalt');
    const uniforms = {
      uSoil: { value: new THREE.Color() },
      uSlabs: { value: 0 },
      uGrit: { value: grit.map },
      uGritRelief: { value: grit.normal },
      uRock: { value: rock.map },
      uRockStuff: { value: rock.orm },
      uRockRelief: { value: rock.normal },
      uRipples: { value: waterRipples() },
    };
    const material = patch(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: grass.map,
        normalMap: grass.normal,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: grass.orm,
        roughness: 1,
        metalness: 0,
        envMapIntensity: 0.7,
      }),
      'ground',
      (shader) => {
        lamplit(shader);
        bindWind(shader);
        Object.assign(shader.uniforms, uniforms, { uWet: scene.wet, uPlan: scene.plan });
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            `#include <common>
            attribute float aRock; attribute vec2 aPaved; attribute float aDepth;
            varying float vRock; varying vec2 vPaved; varying float vDepth; varying vec2 vGround;
            varying float vBroad;
            ${NOISE_GLSL}`,
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            vRock = aRock; vPaved = aPaved; vDepth = aDepth; vGround = position.xz;
            vBroad = atlasNoise(vGround * 0.021) + 0.55 * atlasNoise(vGround * 0.083);`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform sampler2D uRock; uniform sampler2D uRockStuff; uniform sampler2D uRockRelief;
            uniform sampler2D uGrit; uniform sampler2D uGritRelief; uniform vec3 uSoil; uniform float uSlabs;
            uniform sampler2D uPlan; uniform float uWet;
            varying float vRock; varying vec2 vPaved; varying float vDepth; varying vec2 vGround;
            varying float vBroad;
            ${NOISE_GLSL}
            ${RIPPLES_GLSL}
            vec3 stone, layers, ledge;
            /** One of three ways to lay rock on a face, by the directions its texture runs in. */
            void layRock(float share, vec3 spot, vec3 dx, vec3 dy, vec3 u, vec3 v) {
              if (share < 0.02) return;
              vec2 at = vec2(dot(spot, u), dot(spot, v));
              vec2 ax = vec2(dot(dx, u), dot(dx, v));
              vec2 ay = vec2(dot(dy, u), dot(dy, v));
              stone += share * textureGrad(uRock, at, ax, ay).rgb;
              layers += share * textureGrad(uRockStuff, at, ax, ay).rgb;
              vec2 tilt = textureGrad(uRockRelief, at, ax, ay).xy * 2.0 - 1.0;
              ledge += share * (tilt.x * u + tilt.y * v);
            }`,
          )
          .replace(
            '#include <map_fragment>',
            /* glsl */ `
            vec3 blades = texture2D(map, vMapUv).rgb;
            // The same texture at another scale and angle hides its own repeat.
            blades = mix(blades, texture2D(map, mat2(0.24, 0.19, -0.19, 0.24) * vMapUv).rgb, 0.45);
            // Laid out from the side, or the layers of a steep face would smear down it.
            vec3 spot = (cameraPosition + vAir) / ${SURFACE_METERS.rock.toFixed(1)};
            vec3 spotX = dFdx(spot), spotY = dFdy(spot);
            stone = layers = ledge = vec3(0.0);
            if (vRock > 0.004) {
              vec3 face = abs(inverseTransformDirection(normalize(vNormal), viewMatrix));
              face = pow(face, vec3(5.0));
              face /= face.x + face.y + face.z;
              layRock(face.x, spot, spotX, spotY, vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0));
              layRock(face.y, spot, spotX, spotY, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0));
              layRock(face.z, spot, spotX, spotY, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0));
            }
            // Occlusion and roughness, painted along with the color.
            vec3 stuff = mix(texture2D(roughnessMap, vMapUv).rgb, layers, vRock);
            vec2 plan = vGround * uSpan + 0.5;
            vec2 above = all(equal(plan, clamp(plan, 0.0, 1.0))) ? texture2D(uPlan, plan).rg : vec2(1.0);
            float shade = above.g;
            // Nothing grows between houses in a town, nor right along walls and curbs.
            float bare = max(vPaved.x, 1.0 - above.r) * (1.0 - vRock);
            float loose = max(bare, vPaved.y * (1.0 - vRock));
            vec2 turned = mat2(0.83, 0.56, -0.56, 0.83) * vGround;
            vec2 onGrit = turned / 5.1;
            vec2 gritX = dFdx(onGrit), gritY = dFdy(onGrit);
            float pixel = length(fwidth(vGround));
            vec3 dirt = vec3(0.5);
            if (loose > 0.004) {
              dirt = mix(textureGrad(uGrit, onGrit, gritX, gritY).rgb,
                textureGrad(uGrit, onGrit * 0.37 + 0.4, gritX * 0.37, gritY * 0.37).rgb, 0.5);
              // Paving slabs, each a little lighter or darker than the next.
              vec2 slab = turned / vec2(1.6, 0.8);
              slab.x += 0.5 * mod(floor(slab.y), 2.0);
              vec2 toJoint = (0.5 - abs(fract(slab) - 0.5)) * vec2(1.6, 0.8);
              float joint = 0.016 / (0.016 + 0.5 * pixel) * (1.0 - smoothstep(0.012, 0.012 + pixel, min(toJoint.x, toJoint.y)));
              float tone = 0.1 * atlasGradient(ivec2(floor(slab))).x * smoothstep(0.5, 0.1, pixel);
              dirt *= 1.0 + uSlabs * vPaved.x * (tone - 0.5 * joint);
            }
            // Sand carries its own color; what lies between houses is colored here.
            diffuseColor.rgb *= mix(mix(mix(blades, stone, vRock) * 1.38, dirt * 1.75, loose),
              uSoil * dirt * 1.75 / max(vColor, vec3(0.02)), bare) * (1.0 + 0.2 * vBroad);
            stuff = mix(stuff, vec3(1.0, 0.9, 0.0), loose);
            // A strip along the shore stays soaked by the last waves.
            float soaked = max(uWet * 0.5, smoothstep(-0.55, -0.05, vDepth + 0.25 * vBroad));
            diffuseColor.rgb *= mix(0.6, 1.0, shade) * (1.0 - 0.42 * soaked) * mix(0.5, 1.0, stuff.r);`,
          )
          .replace(
            '#include <roughnessmap_fragment>',
            'float roughnessFactor = stuff.g * mix(1.0, 0.7, soaked * soaked);',
          )
          .replace(
            '#include <normal_fragment_maps>',
            `vec3 relief = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
            relief.xy *= normalScale;
            if (loose > 0.004)
              relief = mix(relief, textureGrad(uGritRelief, onGrit, gritX, gritY).xyz * 2.0 - 1.0, loose);
            normal = normalize(mix(normalize(tbn * relief),
              normalize(normalize(vNormal) + (viewMatrix * vec4(ledge * 1.2, 0.0)).xyz), vRock));`,
          )
          .replace(
            '#include <aomap_fragment>',
            // Sky light is what crowns and walls block; the sun has its own shadows.
            `#include <aomap_fragment>
            reflectedLight.indirectDiffuse *= shade * stuff.r;
            // Ripples are lenses: where they curve one way they gather sunlight into
            // bright lines on the bed, where they curve the other way they spread it.
            if (vDepth > 0.02 && vDepth < 7.0) {
              float bend = 1.0 - min(vDepth, 1.6) * 0.95 * atlasRipples(vGround + 0.35 * vec2(vDepth)).z;
              float gathered = clamp(0.42 / (abs(bend) + 0.12), 0.3, 3.2);
              reflectedLight.directDiffuse *= mix(1.0, gathered, smoothstep(0.02, 0.4, vDepth) * exp(-vDepth * 0.5));
            }`,
          );
        // Ridges and banks catch the light of the air behind them; level ground does
        // not, and neither do hills so far off that haze has swallowed them.
        rimLight(
          shader,
          `0.14 * smoothstep(0.04, 0.3, 1.0 - inverseTransformDirection(normalize(vNormal), viewMatrix).y)
            * smoothstep(700.0, 150.0, length(vAir))`,
        );
      },
    );
    return {
      material,
      uniforms,
      dispose() {
        material.dispose();
        [grass, rock, grit].forEach(disposeTextures);
      },
    };
  }, []);
  useEffect(() => () => surface.dispose(), [surface]);
  const { soil, slabs } = groundColors(gen, world);
  surface.uniforms.uSoil.value.copy(soil);
  surface.uniforms.uSlabs.value = slabs ? 1 : 0;

  return (
    <>
      <mesh geometry={core} material={surface.material} name="terrain" receiveShadow />
      <mesh
        geometry={apron}
        material={surface.material}
        name="surroundings"
        userData={{ helper: true }}
      />
    </>
  );
}
