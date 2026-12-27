'use client';

import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { QUALITY_LEVELS } from '@/config/constants';
import { mulberry32 } from '@/lib/rng';
import { groundColors } from '@/lib/terrain-color';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { UNREFLECTED, WIND_GLSL, bindWind, lamplit, patch, translucent } from './shaders';

/** Grass grows in a square of this half-width around the point the camera looks at. */
const REACH = { mobile: 0, balanced: 38, quality: 50 } as const;
/** Above this height single blades are smaller than a pixel. */
const VISIBLE_BELOW = 95;

/** Blades in one tuft: where each stands, which way it leans, its height. */
const TUFT = [
  { x: 0, z: 0, turn: 0, tall: 1 },
  { x: 0.11, z: 0.05, turn: 1.9, tall: 0.74 },
  { x: -0.07, z: 0.12, turn: 3.6, tall: 0.86 },
  { x: -0.04, z: -0.12, turn: 5.1, tall: 0.6 },
];

/** Tapering blades of two segments. `aBlade` is offset x and z, turn and height within the tuft. */
function tuftGeometry(): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  const position: number[] = [];
  const blade: number[] = [];
  const index: number[] = [];
  TUFT.forEach((b, i) => {
    position.push(-0.5, 0, 0, 0.5, 0, 0, -0.36, 0.5, 0, 0.36, 0.5, 0, 0, 1, 0);
    for (let k = 0; k < 5; k++) blade.push(b.x, b.z, b.turn, b.tall);
    const a = i * 5;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2, a + 2, a + 3, a + 4);
  });
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  // Overwritten in the shader, but the material's shader expects the attribute.
  g.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute(
      position.map((_, i) => (i % 3 === 1 ? 1 : 0)),
      3,
    ),
  );
  g.setAttribute('aBlade', new THREE.Float32BufferAttribute(blade, 4));
  g.setIndex(index);
  return g;
}

/**
 * Instanced tufts that never move in memory: each one owns a fixed spot in a
 * repeating square, and the vertex shader wraps that square around the camera.
 * Height, ground color and where grass may grow come from textures.
 */
export function Grass({
  gen,
  world,
  groundMap,
}: {
  gen: GeneratedWorld;
  world: WorldState;
  groundMap: THREE.Texture;
}) {
  const quality = useUIStore((s) => s.quality);
  const count = QUALITY_LEVELS[quality].grass;
  const reach = REACH[quality];
  const density = world.vegetation.density;

  const geometry = useMemo(() => {
    const g = tuftGeometry();
    const rng = mulberry32(1913);
    const spot = new Float32Array(count * 2);
    const tuft = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      spot[i * 2] = rng();
      spot[i * 2 + 1] = rng();
      tuft[i * 4] = 0.6 + rng() * 0.7; // height
      tuft[i * 4 + 1] = rng() * Math.PI * 2; // facing
      tuft[i * 4 + 2] = 0.2 + rng() * 0.6; // droop
      tuft[i * 4 + 3] = rng(); // tone and survival
    }
    g.setAttribute('aSpot', new THREE.InstancedBufferAttribute(spot, 2));
    g.setAttribute('aTuft', new THREE.InstancedBufferAttribute(tuft, 4));
    g.instanceCount = count;
    return g;
  }, [count]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const ground = useMemo(() => {
    const { res, heights } = gen;
    const colors = groundColors(gen, world);
    const relief = new Uint16Array(res * res * 4);
    const tint = new Uint8Array(res * res * 4);
    const srgb = (v: number) =>
      Math.round(255 * Math.min(1, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    const half = THREE.DataUtils.toHalfFloat;
    for (let i = 0; i < heights.length; i++) {
      relief[i * 4] = half(heights[i]);
      relief[i * 4 + 1] = half(colors.grass[i]);
      relief[i * 4 + 3] = half(1);
      for (let c = 0; c < 3; c++) tint[i * 4 + c] = srgb(colors.rgb[i * 3 + c]);
      tint[i * 4 + 3] = 255;
    }
    const make = (
      data: Uint16Array<ArrayBuffer> | Uint8Array<ArrayBuffer>,
      type: THREE.TextureDataType,
    ) => {
      const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, type);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    };
    const reliefMap = make(relief, THREE.HalfFloatType);
    const tintMap = make(tint, THREE.UnsignedByteType);
    tintMap.colorSpace = THREE.SRGBColorSpace;
    return { reliefMap, tintMap };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gen, world.terrain.style, world.terrain.amplitude, world.seed, world.water.enabled]);
  useEffect(
    () => () => {
      ground.reliefMap.dispose();
      ground.tintMap.dispose();
    },
    [ground],
  );

  const { material, uniforms } = useMemo(() => {
    const uniforms = {
      uRelief: { value: null as THREE.Texture | null },
      uTint: { value: null as THREE.Texture | null },
      uPlan: { value: null as THREE.Texture | null },
      /** Centre x and z, half-width, share of blades that stand. */
      uField: { value: new THREE.Vector4() },
      uWorldSize: { value: 1 },
      uSamples: { value: 1 },
    };
    const material = patch(
      new THREE.MeshStandardMaterial({
        side: THREE.DoubleSide,
        roughness: 0.82,
        envMapIntensity: 0.5,
      }),
      'grass',
      (shader) => {
        Object.assign(shader.uniforms, uniforms);
        bindWind(shader);
        lamplit(shader);
        translucent(shader);
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            /* glsl */ `#include <common>
            attribute vec2 aSpot;
            attribute vec4 aTuft;
            attribute vec4 aBlade;
            uniform sampler2D uRelief; uniform sampler2D uTint; uniform sampler2D uPlan;
            uniform vec4 uField; uniform float uWorldSize; uniform float uSamples;
            varying vec3 vBlade;
            ${WIND_GLSL}`,
          )
          .replace(
            '#include <beginnormal_vertex>',
            // Mostly upright normals: a lawn should shade like the ground it covers.
            `float facing = aTuft.y + aBlade.z;
            vec3 objectNormal = normalize(vec3(sin(facing) * 0.4, 1.0, cos(facing) * 0.4));`,
          )
          .replace(
            '#include <begin_vertex>',
            /* glsl */ `
            float span = uField.z * 2.0;
            vec2 spot = uField.xy - uField.z + mod(aSpot * span - uField.xy + uField.z, span);
            vec2 plan = spot / uWorldSize + 0.5;
            // Heightfield samples sit on the grid's corners, texels on their centres.
            vec2 cell = (plan * (uSamples - 1.0) + 0.5) / uSamples;
            vec4 relief = texture2D(uRelief, cell);
            float open = texture2D(uPlan, plan).r * relief.g;
            float away = length(spot - uField.xy) / uField.z;
            float clump = 0.5 + 0.5 * atlasNoise(spot * 0.32);
            float stands = step(aTuft.w, open * uField.w * (0.5 + clump) * (1.0 - smoothstep(0.5, 1.0, away)));
            if (plan.x < 0.0 || plan.y < 0.0 || plan.x > 1.0 || plan.y > 1.0) stands = 0.0;
            // Lawns between buildings are mown; open country is not.
            float mown = texture2D(uPlan, plan).b;

            float tall = aTuft.x * aBlade.w * mix(0.2, 0.34 + 0.42 * clump, mown) * stands;
            float t = position.y;
            float gust = atlasGust(spot);
            // Blades bow downwind as a curve: the tip travels far, the root not at all.
            float bow = (aTuft.z * 0.5 + gust * 0.62) * t * t;
            vec2 across = vec2(cos(facing), -sin(facing));
            vec2 droop = vec2(sin(facing), cos(facing)) * aTuft.z * 0.5 * t * t;
            float shiver = sin(uTime * 5.0 + aTuft.w * 40.0 + aBlade.z) * 0.035 * gust * t;
            float wide = 0.034 + 0.085 * away; // far blades widen so the lawn stays full
            vec2 lean = uWind.xy * (gust * 0.55 * t * t + shiver) + droop;
            vec2 at = spot + aBlade.xy * (1.0 + 2.0 * away);
            vec3 transformed = vec3(
              at.x + across.x * position.x * wide * stands + lean.x * tall,
              relief.r + tall * t * (1.0 - 0.28 * bow) - 0.02,
              at.y + across.y * position.x * wide * stands + lean.y * tall);

            vec3 earth = texture2D(uTint, cell).rgb;
            float tone = 0.8 + aTuft.w * 0.3 + (clump - 0.5) * 0.3;
            vec3 tip = earth * vec3(1.02, 1.2, 0.66) + vec3(0.006, 0.012, 0.0);
            // Blades bent over by a gust catch the light, so waves of it run across a meadow.
            tip *= mix(vec3(0.86, 0.9, 0.96), vec3(1.26, 1.2, 1.0), smoothstep(0.1, 1.1, gust));
            vBlade = mix(earth * 0.4, tip, t) * tone;`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vBlade;')
          .replace('#include <color_fragment>', 'diffuseColor.rgb = vBlade;')
          .replace(
            '#include <normal_fragment_begin>',
            '#include <normal_fragment_begin>\nnormal = normalize(vNormal);',
          );
      },
    );
    return { material, uniforms };
  }, []);
  useEffect(() => () => material.dispose(), [material]);

  uniforms.uRelief.value = ground.reliefMap;
  uniforms.uTint.value = ground.tintMap;
  uniforms.uPlan.value = groundMap;
  uniforms.uWorldSize.value = gen.size;
  uniforms.uSamples.value = gen.res;

  const mesh = useMemo(() => {
    const m = new THREE.Mesh(geometry, material);
    m.name = 'grass';
    m.layers.set(UNREFLECTED);
    m.frustumCulled = false; // blades are placed by the shader
    m.receiveShadow = true;
    m.userData.helper = true; // stays out of model exports
    return m;
  }, [geometry, material]);

  const look = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    const p = camera.position;
    const height = p.y - gen.heightAt(p.x, p.z);
    mesh.visible = count > 0 && height < VISIBLE_BELOW;
    if (!mesh.visible) return;
    // Centre the field ahead of the camera, where the ground is in view.
    camera.getWorldDirection(look);
    const level = Math.hypot(look.x, look.z) || 1;
    const ahead = Math.min(
      reach * 0.72,
      Math.max(reach * 0.35, height * (level / Math.max(0.12, -look.y))),
    );
    const fade = 1 - THREE.MathUtils.smoothstep(height, VISIBLE_BELOW * 0.55, VISIBLE_BELOW);
    uniforms.uField.value.set(
      p.x + (look.x / level) * ahead,
      p.z + (look.z / level) * ahead,
      reach,
      (0.55 + density * 0.75) * fade,
    );
  });

  return <primitive object={mesh} />;
}
