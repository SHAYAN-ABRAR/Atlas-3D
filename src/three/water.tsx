'use client';

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { LIGHTING_PRESETS } from '@/config/constants';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { NOISE_GLSL, patch, scene } from './shaders';

const WATER_COLORS: Record<string, string> = {
  cyberpunk: '#0d1b2e',
  night: '#0c1a2a',
  rain: '#22333d',
  overcast: '#31424d',
};

/** Water carries on past the map to the horizon. */
const REACH = 3.2;

export function Water({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const color = WATER_COLORS[world.lighting.preset] ?? '#2f5a5e';

  const geometry = useMemo(() => {
    const { size, res } = gen;
    const half = size / 2;
    // The outermost ring of vertices sits at the horizon, the rest on the map.
    const segments = res + 1;
    const geo = new THREE.PlaneGeometry(size, size, segments, segments);
    geo.rotateX(-Math.PI / 2);
    const positions = geo.attributes.position;
    const depths = new Float32Array(positions.count);
    const step = size / (res - 1);
    for (let i = 0; i < positions.count; i++) {
      const col = i % (segments + 1);
      const row = Math.floor(i / (segments + 1));
      const place = (k: number) =>
        k === 0 ? -size * REACH : k === segments ? size * REACH : -half + (k - 1) * step;
      const x = place(col);
      const z = place(row);
      const outside = Math.abs(x) > half + 1 || Math.abs(z) > half + 1;
      const level = gen.waterAt(x, z);
      const ground = outside ? gen.apronAt(x, z) : gen.heightAt(x, z);
      const depth = level - ground;
      // Dry land has no water level of its own; keep its vertices near the
      // ground so the surface next to a bank does not plunge away.
      positions.setXYZ(i, x, Math.max(level, ground - 6), z);
      depths[i] = outside && !gen.geo ? 14 : Math.max(-6, depth);
    }
    geo.setAttribute('waterDepth', new THREE.BufferAttribute(depths, 1));
    return geo;
  }, [gen]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const material = useMemo(
    () =>
      patch(
        new THREE.MeshPhysicalMaterial({
          transparent: true,
          opacity: 0.92,
          roughness: 0.13,
          metalness: 0,
          ior: 1.333,
          specularIntensity: 1,
          depthWrite: false,
        }),
        'water',
        (shader) => {
          shader.uniforms.uTime = scene.time;
          shader.uniforms.uWind = scene.wind;
          shader.vertexShader = shader.vertexShader
            .replace(
              '#include <common>',
              '#include <common>\nattribute float waterDepth; varying float vWaterDepth; varying vec2 vWaterPosition;',
            )
            .replace(
              '#include <begin_vertex>',
              '#include <begin_vertex>\nvWaterDepth = waterDepth; vWaterPosition = position.xz;',
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>
              uniform float uTime; uniform vec3 uWind; varying float vWaterDepth; varying vec2 vWaterPosition;
              ${NOISE_GLSL}`,
            )
            .replace(
              '#include <color_fragment>',
              /* glsl */ `#include <color_fragment>
              if (vWaterDepth < 0.015) discard;
              float depthBlend = 1.0 - exp(-max(vWaterDepth, 0.0) * 0.6);
              diffuseColor.rgb = mix(diffuseColor.rgb * vec3(1.5, 1.42, 1.02), diffuseColor.rgb * 0.66, depthBlend);
              // A hand's depth already mirrors the sky; the bed shows through for a metre.
              diffuseColor.a *= mix(0.22, 0.98, 1.0 - exp(-max(vWaterDepth, 0.0) * 2.0));`,
            )
            // Ripples are the slope of drifting noise at three scales; they fade
            // at the bank and into the distance.
            .replace(
              '#include <roughnessmap_fragment>',
              // Waves too small to draw still scatter the sky's reflection.
              `#include <roughnessmap_fragment>
              roughnessFactor = mix(roughnessFactor, 0.34, smoothstep(0.15, 1.6, length(fwidth(vWaterPosition))));`,
            )
            .replace(
              '#include <normal_fragment_maps>',
              /* glsl */ `#include <normal_fragment_maps>
              vec2 slope = vec2(0.0);
              float calm = 1.0 / (1.0 + length(vViewPosition) * 0.006);
              float pixel = length(fwidth(vWaterPosition));
              for (int k = 0; k < 3; k++) {
                float f = k == 0 ? 0.16 : (k == 1 ? 0.47 : 1.25);
                // A ripple smaller than two pixels would only sparkle.
                float a = (k == 0 ? 0.62 : (k == 1 ? 0.3 : 0.14)) * (1.0 - smoothstep(0.12, 0.45, pixel * f));
                vec2 q = vWaterPosition * f - uWind.xy * uTime * (0.32 + float(k) * 0.24);
                float e = 0.12;
                float here = atlasNoise(q);
                slope += a * f * vec2(atlasNoise(q + vec2(e, 0.0)) - here, atlasNoise(q + vec2(0.0, e)) - here) / e;
              }
              slope *= smoothstep(0.0, 1.4, vWaterDepth) * (0.5 + 0.5 * uWind.z) * mix(0.35, 1.0, calm);
              normal = normalize(normal + mat3(viewMatrix) * vec3(-slope.x, 0.0, -slope.y));`,
            );
        },
      ),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  material.color.set(color);
  // The moon is lit far brighter than life, so its glitter is held back.
  material.specularIntensity = LIGHTING_PRESETS[world.lighting.preset].stars ? 0.3 : 1;

  return <mesh name="water" geometry={geometry} material={material} receiveShadow />;
}
