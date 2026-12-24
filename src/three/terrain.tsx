'use client';

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { groundColors } from '@/lib/terrain-color';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { NOISE_GLSL, patch, scene } from './shaders';
import { SURFACE_METERS, createSurface, disposeTextures } from './textures';

/** The surrounding land reaches this many world widths from the centre. */
const APRON_REACH = 3.2;
const APRON_CELLS = 84;

/** The world itself, one vertex per heightfield sample. */
function coreGeometry(gen: GeneratedWorld, world: WorldState): THREE.BufferGeometry {
  const { size, res, heights } = gen;
  const { rgb, rock } = groundColors(gen, world);
  const geo = new THREE.PlaneGeometry(size, size, res - 1, res - 1);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, heights[i]);
    uv.setXY(i, pos.getX(i) / SURFACE_METERS.grass, pos.getZ(i) / SURFACE_METERS.grass);
  }
  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  geo.setAttribute('aRock', new THREE.BufferAttribute(rock, 1));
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
  const { rgb } = groundColors(gen, world);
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
  const average = [0, 0, 0];
  for (let i = 0; i < rgb.length; i++) average[i % 3] += rgb[i] / (rgb.length / 3);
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
      const cx = Math.round(((Math.min(half, Math.max(-half, x)) + half) / size) * (res - 1));
      const cz = Math.round(((Math.min(half, Math.max(-half, z)) + half) / size) * (res - 1));
      const from = (cz * res + cx) * 3;
      const away = Math.min(1, (Math.max(Math.abs(x), Math.abs(z)) - half) / (size * 0.35));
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
  // The dive must not tilt the light on the border, so it joins afterwards.
  geo.setIndex(land);
  geo.computeVertexNormals();
  geo.setIndex(land.concat(skirt));
  const normal = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < normal.count; i++) if (normal.getY(i) === 0) normal.setXYZ(i, 0, 1, 0);
  return geo;
}

export function Terrain({
  gen,
  world,
  groundMap,
}: {
  gen: GeneratedWorld;
  world: WorldState;
  groundMap: THREE.Texture;
}) {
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
    const uniforms = {
      uRock: { value: rock.map },
      uGroundMap: { value: null as THREE.Texture | null },
      uWorldSize: { value: 1 },
    };
    const material = patch(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: grass.map,
        normalMap: grass.normal,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.7,
      }),
      'ground',
      (shader) => {
        Object.assign(shader.uniforms, uniforms, { uWet: scene.wet, uGlow: scene.glow });
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nattribute float aRock; varying float vRock; varying vec2 vGround;',
          )
          .replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvRock = aRock; vGround = position.xz;',
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform sampler2D uRock; uniform sampler2D uGroundMap; uniform float uWorldSize; uniform float uWet; uniform float uGlow;
            varying float vRock; varying vec2 vGround;
            ${NOISE_GLSL}`,
          )
          .replace(
            '#include <map_fragment>',
            /* glsl */ `
            vec3 blades = texture2D(map, vMapUv).rgb;
            // The same texture at another scale and angle hides its own repeat.
            blades = mix(blades, texture2D(map, mat2(0.24, 0.19, -0.19, 0.24) * vMapUv).rgb, 0.45);
            vec3 stone = texture2D(uRock, vGround / ${SURFACE_METERS.rock.toFixed(1)}).rgb;
            float broad = atlasNoise(vGround * 0.021) + 0.55 * atlasNoise(vGround * 0.083);
            diffuseColor.rgb *= mix(blades, stone, vRock) * 1.38 * (1.0 + 0.2 * broad);
            vec2 plan = vGround / uWorldSize + 0.5;
            float shade = 1.0;
            float street = 0.0;
            if (plan.x > 0.0 && plan.y > 0.0 && plan.x < 1.0 && plan.y < 1.0) {
              vec3 facts = texture2D(uGroundMap, plan).rgb;
              shade = facts.g;
              street = 1.0 - facts.b;
            }
            diffuseColor.rgb *= mix(0.6, 1.0, shade) * (1.0 - 0.22 * uWet);`,
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
            totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.72, 0.42) * uGlow * 0.13 * street;`,
          )
          .replace(
            '#include <aomap_fragment>',
            // Sky light is what crowns and walls block; the sun has its own shadows.
            `#include <aomap_fragment>
            reflectedLight.indirectDiffuse *= shade;`,
          );
      },
    );
    return {
      material,
      uniforms,
      dispose() {
        material.dispose();
        disposeTextures(grass);
        disposeTextures(rock);
      },
    };
  }, []);
  useEffect(() => () => surface.dispose(), [surface]);
  surface.uniforms.uGroundMap.value = groundMap;
  surface.uniforms.uWorldSize.value = gen.size;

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
