import * as THREE from 'three';
import { settle } from '@/lib/easing';

/**
 * Shader additions shared by the whole scene. They extend three's standard
 * materials instead of replacing them, so lights, shadows, fog and the sky's
 * reflections keep working everywhere.
 */

/** Values that change every frame, shared by every material that uses them. */
export const scene = {
  time: { value: 0 },
  /** Ground direction in x and y, strength in z. */
  wind: { value: new THREE.Vector3(0.83, 0.55, 1) },
  /** How bright lamps and windows are: 0 at noon, above 1 at night. */
  glow: { value: 0 },
  /** 0 dry, 1 soaked. */
  wet: { value: 0 },
};

type Shader = THREE.WebGLProgramParametersWithUniforms;

/**
 * The scene's film stock, installed as three's custom tone mapping. AgX keeps
 * bright colors from turning neon; the grade after it restores the contrast
 * and color it takes out of daylight.
 */
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  /* glsl */ `vec3 CustomToneMapping( vec3 color ) {
    color = pow( AgXToneMapping( color ), vec3( 1.22 ) );
    return saturate( mix( vec3( dot( color, vec3( 0.2126, 0.7152, 0.0722 ) ) ), color, 1.3 ) );
  }`,
);
export const SCENE_TONE_MAPPING = THREE.CustomToneMapping;

/** Appends code after one of three's shader chunks. */
function after(source: string, chunk: string, code: string): string {
  return source.replace(`#include <${chunk}>`, `#include <${chunk}>\n${code}`);
}

/** Adds a patch to a material and keeps its compiled program separate from unpatched ones. */
export function patch<T extends THREE.Material>(
  material: T,
  key: string,
  apply: (shader: Shader) => void,
): T {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey.call(material);
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    apply(shader);
  };
  material.customProgramCacheKey = () => `${previousKey}|atlas-${key}`;
  return material;
}

/** Perlin gradient noise over integer hashes, so it never degrades far from the origin. */
export const NOISE_GLSL = /* glsl */ `
vec2 atlasGradient(ivec2 cell) {
  uvec2 v = uvec2(cell) * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return vec2(v & 0xffffu) / 32767.5 - 1.0;
}
float atlasNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = p - cell;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 i = ivec2(cell);
  return mix(
    mix(dot(atlasGradient(i), f), dot(atlasGradient(i + ivec2(1, 0)), f - vec2(1.0, 0.0)), u.x),
    mix(dot(atlasGradient(i + ivec2(0, 1)), f - vec2(0.0, 1.0)),
        dot(atlasGradient(i + ivec2(1, 1)), f - vec2(1.0, 1.0)), u.x),
    u.y);
}
`;

/** Gusts are patches of noise that travel downwind, not a wave everything obeys at once. */
export const WIND_GLSL = /* glsl */ `
${NOISE_GLSL}
uniform float uTime;
uniform vec3 uWind;
float atlasGust(vec2 ground) {
  vec2 drift = ground * 0.021 - uWind.xy * uTime * 0.34;
  float gust = atlasNoise(drift) + 0.5 * atlasNoise(drift * 2.6 + 9.2);
  return max(0.0, 0.42 + gust) * uWind.z;
}
`;

export const bindWind = (shader: Shader) => {
  shader.uniforms.uTime = scene.time;
  shader.uniforms.uWind = scene.wind;
};

/* ------------------------------------------------------------------ */
/* Buildings: construction animation and contact shade                 */
/* ------------------------------------------------------------------ */

const CURVE_STEPS = 32;
const CURVE = Float32Array.from({ length: CURVE_STEPS + 1 }, (_, i) => settle(i / CURVE_STEPS));

export const GROW_SECONDS = 1.1;

/**
 * Buildings rise out of the ground at full proportion, eased by a cubic-bezier
 * curve, each with its own delay. A building that only changed height moves
 * from its old roofline to the new one. The shadow pass uses the same code.
 */
export function growing<T extends THREE.Material>(material: T, time: { value: number }): T {
  return patch(material, 'grow', (shader) => {
    shader.uniforms.uGrowTime = time;
    shader.uniforms.uGrowCurve = { value: CURVE };
    shader.vertexShader = after(
      shader.vertexShader,
      'common',
      /* glsl */ `
      attribute vec4 aGrow; // ground, height, delay, starting share of the height
      uniform float uGrowTime;
      uniform float uGrowCurve[${CURVE_STEPS + 1}];
      varying float vAbove;
      float atlasEase(float t) {
        float x = clamp(t, 0.0, 1.0) * ${CURVE_STEPS}.0;
        int i = int(min(x, ${CURVE_STEPS - 1}.0));
        return mix(uGrowCurve[i], uGrowCurve[i + 1], x - float(i));
      }`,
    );
    shader.vertexShader = after(
      shader.vertexShader,
      'begin_vertex',
      /* glsl */ `
      vAbove = transformed.y - aGrow.x;
      float grown = atlasEase((uGrowTime - aGrow.z) / ${GROW_SECONDS.toFixed(2)});
      if (aGrow.w <= 1.0) transformed.y -= (1.0 - grown) * (1.0 - aGrow.w) * aGrow.y;
      else transformed.y = aGrow.x + vAbove * mix(aGrow.w, 1.0, grown);`,
    );
    shader.uniforms.uStreetGlow = scene.glow;
    shader.fragmentShader = after(
      shader.fragmentShader,
      'common',
      'varying float vAbove; uniform float uStreetGlow;',
    );
    // Walls darken where they meet the ground, as light has less sky to come from.
    shader.fragmentShader = after(
      shader.fragmentShader,
      'color_fragment',
      'diffuseColor.rgb *= mix(0.6, 1.0, smoothstep(-0.3, 3.4, vAbove));',
    );
    // After dark the street's lamps light the lower floors.
    shader.fragmentShader = after(
      shader.fragmentShader,
      'emissivemap_fragment',
      'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.72, 0.42) * uStreetGlow * 0.2 * exp(-max(vAbove, 0.0) / 7.0);',
    );
  });
}

/* ------------------------------------------------------------------ */
/* Detail parts: material per vertex                                   */
/* ------------------------------------------------------------------ */

/**
 * One material for railings, ducts, cars, lamps and people. Every vertex says
 * how rough, metallic and luminous it is, and how much instance color it takes.
 */
export function detailMaterial(): THREE.MeshStandardMaterial {
  return patch(new THREE.MeshStandardMaterial({ vertexColors: true }), 'detail', (shader) => {
    shader.uniforms.uGlow = scene.glow;
    shader.vertexShader = after(
      shader.vertexShader,
      'common',
      'attribute vec4 aSurface; varying vec3 vSurface;',
    );
    shader.vertexShader = after(
      shader.vertexShader,
      'color_vertex',
      /* glsl */ `
        vSurface = aSurface.xyz;
        #ifdef USE_INSTANCING_COLOR
          vColor.xyz = color.xyz * mix(vec3(1.0), instanceColor.xyz, aSurface.w);
        #endif`,
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'common',
      'varying vec3 vSurface; uniform float uGlow;',
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'roughnessmap_fragment',
      'roughnessFactor = vSurface.x;',
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'metalnessmap_fragment',
      'metalnessFactor = vSurface.y;',
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'emissivemap_fragment',
      'totalEmissiveRadiance += diffuseColor.rgb * vSurface.z * uGlow;',
    );
  });
}

/* ------------------------------------------------------------------ */
/* Pavement                                                            */
/* ------------------------------------------------------------------ */

/**
 * Asphalt that has been driven on: polished wheel tracks, grime along the
 * gutters, uneven tone across the district, and standing water in the rain.
 */
export function pavementShader(shader: Shader) {
  shader.uniforms.uWet = scene.wet;
  shader.vertexShader = after(
    shader.vertexShader,
    'common',
    'attribute vec2 aLane; varying vec2 vLane; varying vec2 vGround;',
  );
  shader.vertexShader = after(
    shader.vertexShader,
    'begin_vertex',
    'vLane = aLane; vGround = (modelMatrix * vec4(transformed, 1.0)).xz;',
  );
  shader.fragmentShader = after(
    shader.fragmentShader,
    'common',
    `uniform float uWet; varying vec2 vLane; varying vec2 vGround;\n${NOISE_GLSL}`,
  );
  shader.fragmentShader = after(
    shader.fragmentShader,
    'map_fragment',
    /* glsl */ `
    float wear = 0.0;
    if (vLane.y > 0.5) {
      float centre = (fract(vLane.x / vLane.y + 0.5) - 0.5) * vLane.y;
      wear = exp(-pow((abs(centre) - 0.82) / 0.3, 2.0));
    }
    float patches = atlasNoise(vGround * 0.045) + 0.5 * atlasNoise(vGround * 0.19);
    diffuseColor.rgb *= (1.0 + 0.16 * patches) * (1.0 - 0.13 * wear);
    diffuseColor.rgb *= 1.0 - 0.3 * uWet;`,
  );
  shader.fragmentShader = after(
    shader.fragmentShader,
    'roughnessmap_fragment',
    /* glsl */ `
    roughnessFactor *= 1.0 - 0.12 * wear;
    float puddle = smoothstep(0.12, 0.34, atlasNoise(vGround * 0.11) + 0.35 * atlasNoise(vGround * 0.6));
    roughnessFactor = mix(roughnessFactor, 0.05, puddle * uWet);`,
  );
}
