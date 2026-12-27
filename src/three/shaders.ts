import * as THREE from 'three';
import { WORLD_SIZE } from '@/config/constants';
import { settle } from '@/lib/easing';
import { surfaceGrain } from './textures';

/**
 * Shader additions shared by the whole scene. They extend three's standard
 * materials instead of replacing them, so lights, shadows, fog and the sky's
 * reflections keep working everywhere.
 */

const texel = (...rgba: number[]): THREE.Texture => {
  const texture = new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
  texture.needsUpdate = true;
  return texture;
};
const [OPEN_GROUND, NO_LAMPS] = [texel(255, 255, 255, 255), texel(0, 0, 0, 255)];

/** Values the whole scene shares; materials hold on to these very objects. */
export const scene = {
  time: { value: 0 },
  /** Ground direction in x and y, strength in z. */
  wind: { value: new THREE.Vector3(0.83, 0.55, 1) },
  /** How bright lamps and windows are: 0 at noon, above 1 at night. */
  glow: { value: 0 },
  /** 0 dry, 1 soaked. */
  wet: { value: 0 },
  /** The world seen from above, see ground-map.ts. Everything lying on the ground takes its shade from it. */
  plan: { value: OPEN_GROUND },
  /** Street lamps seen from above: the light they throw on the ground in red, the lamps themselves in green. */
  lamps: { value: NO_LAMPS },
  /** One over the width of the map those two cover. */
  span: { value: 1 / WORLD_SIZE },
  /** Headlights seen from above, drawn anew every frame; see traffic.tsx. */
  beams: { value: NO_LAMPS },
  /** The middle of that picture, x and z, and one over its width. */
  beamsAt: { value: new THREE.Vector3() },
};

export const NO_BEAMS = NO_LAMPS;

/** Layer for what is too small to be missed in the water's reflection; see the `Mirror` in water.tsx. */
export const UNREFLECTED = 1;

/** Hands out a map of the world from above for as long as its owner is mounted. */
export function share(slot: 'plan' | 'lamps', map: THREE.Texture, size: number) {
  scene[slot].value = map;
  scene.span.value = 1 / size;
  return () => {
    if (scene[slot].value === map) scene[slot].value = slot === 'plan' ? OPEN_GROUND : NO_LAMPS;
  };
}

/** The sun, for effects that look at it from outside the lit materials. */
export const sunlight = {
  light: null as THREE.DirectionalLight | null,
  /** How far from the camera its shadow map reaches. */
  reach: 1,
  /** Strength of its rays through the haze. */
  beams: 0,
};

type Shader = THREE.WebGLProgramParametersWithUniforms;

/** ACES filmic, in every light. The post-processing pass applies the same curve when it runs. */
export const SCENE_TONE_MAPPING = THREE.ACESFilmicToneMapping;

/* ------------------------------------------------------------------ */
/* Air                                                                 */
/* ------------------------------------------------------------------ */

/**
 * The scene's haze, shared by the sky and by every material that takes fog.
 * Row 0: direction to the sun, and the height the haze lies at. Row 1: what the
 * haze adds toward the sun, and how fast it thins out with height. Row 2: its
 * own color, and its density. Row 3: how far from the centre the land ends. It
 * is a typed array because three copies vectors when it clones a material's
 * uniforms, but keeps typed arrays by reference.
 */
export const air = { value: new Float32Array(16) };

export const AIR_GLSL = /* glsl */ `
uniform vec4 uAir[4];
vec3 atlasHaze(vec3 d) {
  float toward = max(dot(d, uAir[0].xyz), 0.0);
  return uAir[2].rgb + uAir[1].rgb * (0.22 * pow(toward, 3.0) + 0.78 * pow(toward, 18.0));
}
`;

// Three mixes fog in after the display transform, which only suits a flat color.
// Light scattered on the way here belongs before it, with all other light.
const chunks = THREE.ShaderChunk;
chunks.fog_pars_vertex = `#ifdef USE_FOG
varying vec3 vAir;
#endif`;
chunks.fog_vertex = `#ifdef USE_FOG
vAir = mvPosition.xyz * mat3(viewMatrix); // from the camera, in world directions
#endif`;
chunks.fog_pars_fragment = /* glsl */ `#ifdef USE_FOG
varying vec3 vAir;
${AIR_GLSL}
vec3 atlasAir(vec3 color) {
  float far = length(vAir);
  float a = max(cameraPosition.y - uAir[0].w, 0.0) * uAir[1].w;
  float b = max(cameraPosition.y + vAir.y - uAir[0].w, 0.0) * uAir[1].w;
  // The mean of exp(-height) between the two ends.
  float mean = abs(b - a) > 0.001 ? (exp(-a) - exp(-b)) / (b - a) : exp(-a);
  float depth = uAir[2].w * far * mix(0.22, 1.0, mean);
  // Blue scatters out first, so what lies behind the haze reddens a little.
  vec3 clear = exp(-depth * depth * vec3(0.84, 1.0, 1.2));
  // Whatever the weather, land and sea have dissolved before they end.
  clear *= 1.0 - smoothstep(0.45, 0.97, length(cameraPosition.xz + vAir.xz) / uAir[3].x);
  return color * clear + atlasHaze(vAir / max(far, 0.001)) * (1.0 - clear);
}
#endif`;
chunks.fog_fragment = '';
chunks.tonemapping_fragment = `#ifdef USE_FOG
gl_FragColor.rgb = atlasAir(gl_FragColor.rgb);
#endif
#ifdef TONE_MAPPING
gl_FragColor.rgb = toneMapping(gl_FragColor.rgb);
#endif`;
for (const { uniforms } of Object.values(THREE.ShaderLib))
  if ('fogColor' in uniforms) uniforms.uAir = air;

/** Appends code after one of three's shader chunks. */
export function after(source: string, chunk: string, code: string): string {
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
#ifndef ATLAS_NOISE
#define ATLAS_NOISE
vec2 atlasGradient(ivec2 cell) {
  uint h = uint(cell.x) * 0x9e3779b1u ^ uint(cell.y) * 0x85ebca77u;
  h = (h ^ h >> 15u) * 0xc2b2ae3du;
  h ^= h >> 16u;
  return vec2(h & 0xffffu, h >> 16u) / 32767.5 - 1.0;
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
#endif
`;

/**
 * Gusts are patches of noise that travel downwind, not a wave everything obeys
 * at once: broad ones, smaller ones inside them, and quick puffs over both.
 */
export const WIND_GLSL = /* glsl */ `
${NOISE_GLSL}
uniform float uTime;
uniform vec3 uWind;
float atlasGust(vec2 ground) {
  vec2 drift = ground * 0.021 - uWind.xy * uTime * 0.34;
  float gust = atlasNoise(drift) + 0.5 * atlasNoise(drift * 2.6 + 9.2)
    + 0.24 * atlasNoise(drift * 7.0 - uWind.xy * uTime * 0.9 + 3.7);
  return max(0.0, 0.42 + gust) * uWind.z;
}
`;

export const bindWind = (shader: Shader) => {
  shader.uniforms.uTime = scene.time;
  shader.uniforms.uWind = scene.wind;
};

/**
 * Two trains of ripples that cross each other, drawn by the wind over the
 * surface of water. Returns their slope, and in z how sharply they curve.
 */
export const RIPPLES_GLSL = /* glsl */ `
uniform sampler2D uRipples; uniform float uTime; uniform vec3 uWind;
vec3 atlasRipples(vec2 at) {
  const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
  vec3 a = texture2D(uRipples, at / 13.0 - uWind.xy * uTime * 0.045).xyz * 2.0 - 1.0;
  vec3 b = texture2D(uRipples, turn * at / 5.2 - turn * vec2(uWind.y, -uWind.x) * uTime * 0.07).xyz * 2.0 - 1.0;
  return vec3(a.xy + b.xy * turn, a.z + b.z);
}
`;

/* ------------------------------------------------------------------ */
/* Lamps, rims and surface grain                                       */
/* ------------------------------------------------------------------ */

/**
 * Light from street lamps and headlights, read off maps of the district instead
 * of hundreds of light sources. `above` is the height over the street.
 */
export const LAMPS_GLSL = /* glsl */ `
#ifndef ATLAS_LAMPS
#define ATLAS_LAMPS
#define ATLAS_LAMP_COLOR vec3(1.0, 0.45, 0.16) // 3000 K
uniform sampler2D uLamps; uniform float uSpan; uniform float uGlow;
uniform sampler2D uBeams; uniform vec3 uBeamsAt;
float atlasLampsOn() { return clamp((uGlow - 0.4) / 0.9, 0.0, 1.0); }
vec3 atlasLamplight(vec3 at, vec3 n, float above) {
  // A wall is lit by the lamps in front of it.
  vec2 plan = (at.xz + n.xz * 3.0) * uSpan;
  float light = texture2D(uLamps, plan + 0.5).r;
  // Nobody has put up lamps past the edge of the map.
  light *= smoothstep(0.52, 0.5, max(abs(plan.x), abs(plan.y)));
  light *= light * 2.0 * mix(0.42, 1.0, max(n.y, 0.0));
  // Lamps shine downward: past their heads only what the street throws back is left.
  light *= mix(0.09 * exp(-max(above, 0.0) * 0.06), 1.0, 1.0 - smoothstep(3.0, 9.5, above));
  // Headlights are dipped: they show the road, and whoever stands in it up to the waist.
  vec2 spot = (at.xz - uBeamsAt.xy) * uBeamsAt.z;
  float beam = texture2D(uBeams, spot + 0.5).r * step(max(abs(spot.x), abs(spot.y)), 0.5);
  beam *= 1.0 - smoothstep(0.5, 2.4, above);
  return (ATLAS_LAMP_COLOR * light + vec3(1.0, 0.79, 0.55) * beam) * atlasLampsOn();
}
#endif
`;

export const bindLamps = (shader: Shader) => {
  shader.uniforms.uLamps = scene.lamps;
  shader.uniforms.uSpan = scene.span;
  shader.uniforms.uGlow = scene.glow;
  shader.uniforms.uBeams = scene.beams;
  shader.uniforms.uBeamsAt = scene.beamsAt;
};

/** Lights a material by the street's lamps. Materials that know their height define ATLAS_ABOVE. */
export function lamplit(shader: Shader) {
  bindLamps(shader);
  shader.fragmentShader = after(shader.fragmentShader, 'common', LAMPS_GLSL);
  shader.fragmentShader = after(
    shader.fragmentShader,
    'emissivemap_fragment',
    /* glsl */ `
    #ifndef ATLAS_ABOVE
    #define ATLAS_ABOVE 0.0
    #endif
    totalEmissiveRadiance += diffuseColor.rgb * (1.0 - 0.7 * metalnessFactor) *
      atlasLamplight(cameraPosition + vAir, inverseTransformDirection(normal, viewMatrix), ATLAS_ABOVE);`,
  );
}

/** A thin sheen where a surface turns away from the eye, in the color of the air behind it. */
export function rimLight(shader: Shader, strength: string) {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <opaque_fragment>',
    /* glsl */ `
    {
      // The shape itself, not its grain, which would streak.
      float turned = 1.0 - min(abs(dot(normalize(vNormal), normalize(vViewPosition))), 1.0);
      outgoingLight += atlasHaze(normalize(vAir)) * pow(turned, 4.0) * ${strength};
    }
    #include <opaque_fragment>`,
  );
}

/**
 * Leaves and blades are thin: sunlight on their far side comes out on this one,
 * warmer and yellower, most of all when a low sun stands behind them. The light
 * three hands over already carries the sun's shadows.
 */
export function translucent(shader: Shader) {
  shader.fragmentShader = after(
    shader.fragmentShader,
    'lights_physical_pars_fragment',
    /* glsl */ `
    void atlasLeaf(const in IncidentLight light, const in vec3 at, const in vec3 n, const in vec3 eye,
      const in vec3 coat, const in PhysicalMaterial material, inout ReflectedLight lit) {
      RE_Direct_Physical(light, at, n, eye, coat, material, lit);
      float behind = pow(saturate(-dot(eye, normalize(light.direction + n * 0.35))), 5.0);
      float low = 1.0 - smoothstep(0.08, 0.7, uAir[0].y);
      lit.directDiffuse += light.color * material.diffuseColor * vec3(1.5, 1.25, 0.4)
        * (0.1 * saturate(0.6 - dot(n, light.direction)) + behind * mix(0.3, 0.8, low));
    }
    #undef RE_Direct
    #define RE_Direct atlasLeaf`,
  );
}

/**
 * Marks light that comes from a lamp, for the glow around it: `LampBloom` in
 * film.tsx reads it back. Without that pass alpha has to stay 1.
 */
export function lampMask(shader: Shader, light: string) {
  shader.fragmentShader = after(
    shader.fragmentShader,
    'opaque_fragment',
    /* glsl */ `
    #ifndef TONE_MAPPING
    gl_FragColor.a = 1.0 - clamp(luminance(${light}) / max(luminance(outgoingLight), 0.0001), 0.0, 1.0);
    #endif`,
  );
}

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
    shader.fragmentShader = after(
      shader.fragmentShader,
      'common',
      '#define ATLAS_ABOVE vAbove\nvarying float vAbove;',
    );
    // Walls darken where they meet the ground: a dirty seam at the very foot,
    // and less sky to be lit by for the first storeys.
    shader.fragmentShader = after(
      shader.fragmentShader,
      'color_fragment',
      `diffuseColor.rgb *= mix(0.5, 1.0, smoothstep(-0.2, 0.7, vAbove))
        * mix(0.74, 1.0, smoothstep(0.0, 9.0, vAbove));`,
    );
  });
}

/* ------------------------------------------------------------------ */
/* Detail parts: material per vertex                                   */
/* ------------------------------------------------------------------ */

/**
 * One material for railings, ducts, cars, lamps and people. Every vertex says
 * how rough, metallic and luminous it is, and how much instance color it takes.
 * A negative glow shines without a halo around it. Whatever is rough also gets
 * the grain of concrete and plaster, laid on from the side a face looks to.
 */
export function detailMaterial(): THREE.MeshStandardMaterial {
  return patch(new THREE.MeshStandardMaterial({ vertexColors: true }), 'detail', (shader) => {
    lamplit(shader);
    shader.uniforms.uGrain = { value: surfaceGrain() };
    shader.vertexShader = after(
      shader.vertexShader,
      'common',
      'attribute vec4 aSurface; varying vec3 vSurface; varying vec3 vPlace; varying vec3 vFacing;',
    );
    shader.vertexShader = after(
      shader.vertexShader,
      'begin_vertex',
      'vPlace = position; vFacing = abs(normal);',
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
      `uniform sampler2D uGrain; varying vec3 vSurface; varying vec3 vPlace; varying vec3 vFacing;
      // Tilts a normal by a height that varies over the surface.
      vec3 atlasBump(vec3 n, float height) {
        vec3 dx = dFdx(-vViewPosition);
        vec3 dy = dFdy(-vViewPosition);
        vec3 a = cross(dy, n);
        vec3 b = cross(n, dx);
        float area = dot(dx, a);
        vec3 bumped = abs(area) * n - sign(area) * (dFdx(height) * a + dFdy(height) * b);
        // A face seen edge-on has no area, and one invalid pixel becomes a black disc in the lens blur.
        float size = length(bumped);
        return size > 0.0 && size < 1e18 ? bumped / size : n;
      }`,
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'color_fragment',
      `vec2 across = vFacing.y > max(vFacing.x, vFacing.z) ? vPlace.xz
        : vFacing.x > vFacing.z ? vPlace.zy : vPlace.xy;
      vec4 grain = texture2D(uGrain, across * 0.55);
      float matte = smoothstep(0.5, 0.78, vSurface.x) * (1.0 - vSurface.y);
      diffuseColor.rgb *= mix(1.0, grain.a * (0.78 + 0.44 * grain.b), matte * 0.8);`,
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'normal_fragment_maps',
      'normal = atlasBump(normal, grain.b * matte * 0.02);',
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'roughnessmap_fragment',
      'roughnessFactor = clamp(vSurface.x * (1.0 + (grain.b - 0.5) * 0.28 * matte), 0.04, 1.0);',
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'metalnessmap_fragment',
      'metalnessFactor = vSurface.y;',
    );
    shader.fragmentShader = after(
      shader.fragmentShader,
      'emissivemap_fragment',
      'vec3 shining = diffuseColor.rgb * vSurface.z * uGlow; totalEmissiveRadiance += abs(shining);',
    );
    rimLight(shader, '0.16');
    lampMask(shader, 'max(shining, 0.0)');
  });
}

/* ------------------------------------------------------------------ */
/* Streets                                                             */
/* ------------------------------------------------------------------ */

/**
 * Sidewalks and road markings: they darken along walls, curbs and under trees,
 * and the street's lamps light them.
 */
export function streetShader(shader: Shader) {
  lamplit(shader);
  shader.uniforms.uPlan = scene.plan;
  shader.fragmentShader = after(shader.fragmentShader, 'common', 'uniform sampler2D uPlan;');
  shader.fragmentShader = after(
    shader.fragmentShader,
    'color_fragment',
    /* glsl */ `
    float shade = texture2D(uPlan, (cameraPosition + vAir).xz * uSpan + 0.5).g;
    diffuseColor.rgb *= mix(0.62, 1.0, shade);`,
  );
  // Sky light is what crowns and walls block; the sun has its own shadows.
  shader.fragmentShader = after(
    shader.fragmentShader,
    'aomap_fragment',
    'reflectedLight.indirectDiffuse *= shade;',
  );
}

/**
 * Asphalt that has been driven on: polished wheel tracks, grime along the
 * gutters, cracks and patched trenches in its older stretches, uneven tone
 * across the district, and standing water in the rain, which mirrors the sky
 * and the lamps above.
 */
export function pavementShader(shader: Shader) {
  streetShader(shader);
  shader.uniforms.uWet = scene.wet;
  shader.vertexShader = after(
    shader.vertexShader,
    'common',
    'attribute vec3 aLane; varying vec3 vLane; varying vec2 vGround;',
  );
  shader.vertexShader = after(
    shader.vertexShader,
    'begin_vertex',
    'vLane = aLane; vGround = (modelMatrix * vec4(transformed, 1.0)).xz;',
  );
  shader.fragmentShader = after(
    shader.fragmentShader,
    'common',
    `uniform float uWet; varying vec3 vLane; varying vec2 vGround;\n${NOISE_GLSL}`,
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
    // Cracks run where a wandering field of noise crosses zero, in tired stretches only.
    float pixel = length(fwidth(vGround));
    float crack = 0.0;
    if (pixel < 0.12 && vLane.y > 0.5) {
      vec2 wander = vGround + 0.3 * vec2(atlasNoise(vGround * 1.7), atlasNoise(vGround * 1.7 + 7.7));
      float tired = smoothstep(0.02, 0.3, atlasNoise(vGround * 0.13 + 17.0) + 0.3 * patches);
      float gap = 0.004 * tired;
      float from = abs(atlasNoise(wander * 0.55)) / 0.42; // metres from the middle of the crack
      crack = gap / (gap + 0.3 * pixel + 0.0001) * (1.0 - smoothstep(gap, gap + pixel, from));
    }
    diffuseColor.rgb *= 1.0 - 0.55 * crack;
    // Trenches dug for pipes and closed again, squared to the street.
    vec2 plot = vLane.xz / vec2(3.4, 17.0);
    vec2 luck = atlasGradient(ivec2(floor(plot)) + 91);
    vec2 inside = abs(fract(plot) - 0.5 - 0.14 * luck) * vec2(3.4, 17.0) - vec2(0.75, 1.3) - 0.45 * luck.yx;
    float seam = max(inside.x, inside.y);
    float trench = step(0.5, luck.x) * step(0.5, vLane.y);
    diffuseColor.rgb *= 1.0 - trench * (0.12 * step(seam, 0.0) + 0.24 * smoothstep(0.025 + pixel, 0.02, abs(seam)));
    diffuseColor.rgb *= 1.0 - 0.34 * uWet;
    // Water stands in the hollows and in worn wheel tracks.
    float puddle = uWet * smoothstep(0.12, 0.34,
      atlasNoise(vGround * 0.11) + 0.35 * atlasNoise(vGround * 0.6) + 0.1 * wear);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.32, 0.34), puddle * 0.8);`,
  );
  shader.fragmentShader = after(
    shader.fragmentShader,
    'roughnessmap_fragment',
    /* glsl */ `
    roughnessFactor *= 1.0 - 0.12 * wear;
    roughnessFactor = mix(roughnessFactor, 0.08 + 0.1 * abs(patches), puddle);`,
  );
  shader.fragmentShader = after(
    shader.fragmentShader,
    'metalnessmap_fragment',
    'metalnessFactor = mix(metalnessFactor, 0.85, puddle);',
  );
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <normal_fragment_maps>',
    `#include <normal_fragment_maps>
    normal = normalize(mix(normal, normalize(vNormal), puddle * 0.94)); // still water is level`,
  );
  shader.fragmentShader = after(
    shader.fragmentShader,
    'emissivemap_fragment',
    /* glsl */ `
    if (uWet > 0.01 && uGlow > 0.4) {
      // A line of sight bounces up off the wet road and passes lamp height somewhere;
      // the map says whether a lamp hangs there. Rough water smears it lengthwise.
      vec3 up = inverseTransformDirection(normal, viewMatrix);
      vec3 bounce = reflect(normalize(vAir), up);
      float mirrored = 0.0;
      for (int k = 0; k < 6; k++) {
        float high = 4.2 + float(k) * 1.15;
        vec2 spot = vGround + bounce.xz * high / max(bounce.y, 0.06);
        mirrored += texture2D(uLamps, spot * uSpan + 0.5).g;
      }
      float graze = pow(1.0 - saturate(dot(up, -normalize(vAir))), 3.0);
      totalEmissiveRadiance += ATLAS_LAMP_COLOR * mirrored * atlasLampsOn() * uWet
        * mix(0.12, 1.0, puddle) * (0.12 + 0.88 * graze) * 1.5;
    }`,
  );
}
