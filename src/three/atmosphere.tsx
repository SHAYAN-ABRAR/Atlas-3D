'use client';

import { Stars } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import {
  LIGHTING_PRESETS,
  QUALITY_LEVELS,
  WORLD_SIZE,
  type LightingPresetDef,
} from '@/config/constants';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { NOISE_GLSL, scene as shared } from './shaders';

/* ------------------------------------------------------------------ */
/* Sky                                                                 */
/* ------------------------------------------------------------------ */

const CLOUDS_GLSL = /* glsl */ `
${NOISE_GLSL}
uniform float uTime; uniform vec3 uWind; uniform vec3 uSun;
uniform float uCover; uniform vec3 uCloudLit; uniform vec3 uCloudShade; uniform float uCloudLight;
uniform vec3 uHaze; uniform vec2 uAir;
float atlasBillow(vec2 p, int octaves) {
  float sum = 0.0;
  float a = 0.62;
  for (int i = 0; i < octaves; i++) {
    sum += a * atlasNoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
    a *= 0.5;
  }
  return sum;
}
vec3 atlasClouds(vec3 d, vec3 sky) {
  if (uCover <= 0.0 || d.y < 0.01) return sky;
  // Projecting onto a flat layer makes clouds shrink toward the horizon.
  vec2 p = d.xz / (d.y + 0.14) * 0.95 - uWind.xy * uTime * 0.004;
  float body = atlasBillow(p, 6);
  float edge = mix(0.42, -0.62, uCover);
  float density = smoothstep(edge, edge + 0.24, body);
  // Less cloud between here and the sun means this side is lit.
  float toward = atlasBillow(p + uSun.xz * 0.16, 4);
  float lit = clamp(0.66 + (body - toward) * 1.6, 0.0, 1.0);
  float sun = max(0.0, dot(d, uSun));
  vec3 cloud = mix(uCloudShade, uCloudLit, lit) * uCloudLight;
  cloud += uCloudLit * uCloudLight * pow(sun, 24.0) * (1.0 - density) * 0.5; // silver lining
  return mix(sky, cloud, density * smoothstep(0.015, 0.16, d.y) * 0.94);
}
// The last few degrees of sky are the same haze that hides distant ground.
float atlasHorizon(vec3 d) { return 1.0 - smoothstep(-0.01, 0.12, d.y); }
`;

// Eyes adapt to blue shade and film does not, so light from the sky loses part of its color.
const SOFTER = `gl_FragColor.rgb = mix(vec3(dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722))), gl_FragColor.rgb, 0.62);`;

interface SkyUniforms {
  uSun: { value: THREE.Vector3 };
  uCover: { value: number };
  uCloudLit: { value: THREE.Color };
  uCloudShade: { value: THREE.Color };
  uCloudLight: { value: number };
  uHaze: { value: THREE.Color };
}

/**
 * The sky for a preset: atmospheric scattering when it is clear, a graded dome
 * otherwise, both with drifting clouds. `linear` renders it for reflections,
 * which skip the display's color transform.
 */
function createSky(
  preset: LightingPresetDef,
  sun: THREE.Vector3,
  clouds: boolean,
  linear: boolean,
) {
  const uniforms: SkyUniforms & Record<string, THREE.IUniform> = {
    uTime: shared.time,
    uWind: shared.wind,
    uSun: { value: sun },
    uCover: { value: clouds ? preset.clouds : 0 },
    uCloudLit: { value: new THREE.Color(preset.cloudColors[0]) },
    uCloudShade: { value: new THREE.Color(preset.cloudColors[1]) },
    uCloudLight: { value: preset.sky ? 1.9 : 1 },
    uHaze: { value: new THREE.Color() },
    uAir: { value: new THREE.Vector2(...(preset.sky?.air ?? [1, 1])) },
  };
  // Fog is mixed in after the display transform, so the horizon must be too.
  const haze = new THREE.Color(preset.fogColor);
  uniforms.uHaze.value = linear ? haze : haze.clone().convertLinearToSRGB();

  let mesh: THREE.Mesh;
  if (preset.sky) {
    const sky = new Sky();
    const material = sky.material;
    Object.assign(material.uniforms, uniforms);
    material.uniforms.sunPosition.value.copy(sun);
    material.uniforms.turbidity.value = preset.sky.turbidity;
    material.uniforms.rayleigh.value = preset.sky.rayleigh;
    material.uniforms.mieCoefficient.value = preset.sky.mieCoefficient;
    material.uniforms.mieDirectionalG.value = preset.sky.mieDirectionalG;
    material.fragmentShader = material.fragmentShader
      .replace('void main() {', `${CLOUDS_GLSL}\nvoid main() {`)
      .replace(
        'gl_FragColor = vec4( retColor, 1.0 );',
        // The model's own output is squeezed for display; undo that and let the
        // scene's tone curve do the job, or blue washes out to white.
        `vec3 air = pow(min(retColor, vec3(3.0)), vec3(uAir.x)) * uAir.y;
        gl_FragColor = vec4( atlasClouds(direction, air), 1.0 );`,
      )
      .replace(
        '#include <colorspace_fragment>',
        `#include <colorspace_fragment>
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, atlasHorizon(direction));
        ${linear ? SOFTER : ''}`,
      );
    mesh = sky;
  } else {
    mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16),
      new THREE.ShaderMaterial({
        uniforms: {
          ...uniforms,
          uZenith: { value: new THREE.Color(preset.zenith) },
          uBase: { value: new THREE.Color(preset.background) },
          uGlowColor: { value: new THREE.Color(preset.sunColor) },
          uMoon: { value: preset.windowGlow > 1.5 ? 1 : 0 },
        },
        vertexShader: `
          varying vec3 vDirection;
          void main() {
            vDirection = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            gl_Position.z = gl_Position.w; // behind everything
          }`,
        fragmentShader: `
          varying vec3 vDirection;
          uniform vec3 uZenith; uniform vec3 uBase; uniform vec3 uGlowColor; uniform float uMoon;
          ${CLOUDS_GLSL}
          void main() {
            vec3 direction = normalize(vDirection);
            vec3 color = mix(uBase, uZenith, pow(max(direction.y, 0.0), 0.55));
            float sun = max(0.0, dot(direction, uSun));
            color += uGlowColor * (0.05 * pow(sun, 8.0) + uMoon * (0.12 * pow(sun, 220.0) + 1.4 * smoothstep(0.99965, 0.99978, sun)));
            gl_FragColor = vec4(atlasClouds(direction, color), 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
            gl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, atlasHorizon(direction));
            ${linear ? SOFTER : ''}
          }`,
        side: THREE.BackSide,
        depthWrite: false,
      }),
    );
  }
  mesh.scale.setScalar(4000);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.name = 'sky';
  return mesh;
}

const disposeSky = (sky: THREE.Mesh) => {
  sky.geometry.dispose();
  (sky.material as THREE.Material).dispose();
};

/** What glass and metal reflect: this sky, the ground, and a hint of skyline. */
function createReflections(gl: THREE.WebGLRenderer, preset: LightingPresetDef, sun: THREE.Vector3) {
  const pmrem = new THREE.PMREMGenerator(gl);
  const surroundings = new THREE.Scene();
  const sky = createSky(preset, sun, true, true);
  sky.scale.setScalar(1000);
  surroundings.add(sky);
  const haze = new THREE.Color(preset.fogColor);
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(900, 24),
    new THREE.MeshBasicMaterial({ color: haze.clone().multiply(new THREE.Color('#6d7058')) }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -12;
  surroundings.add(ground);
  const block = new THREE.BoxGeometry(1, 1, 1);
  const tones = [0.34, 0.46, 0.56].map(
    (k) => new THREE.MeshBasicMaterial({ color: haze.clone().multiplyScalar(k) }),
  );
  for (let i = 0; i < 44; i++) {
    const a = (i / 44) * Math.PI * 2;
    const wave = Math.sin(i * 12.9898) * 43758.5453;
    const roll = wave - Math.floor(wave);
    const tower = new THREE.Mesh(block, tones[i % 3]);
    const r = 120 + roll * 90;
    tower.scale.set(11 + roll * 12, 14 + roll * roll * 58, 12);
    tower.position.set(Math.cos(a) * r, tower.scale.y / 2 - 12, Math.sin(a) * r);
    tower.rotation.y = -a;
    surroundings.add(tower);
  }
  const target = pmrem.fromScene(surroundings, 0.02, 0.1, 3000);
  pmrem.dispose();
  disposeSky(sky);
  ground.geometry.dispose();
  (ground.material as THREE.Material).dispose();
  block.dispose();
  tones.forEach((t) => t.dispose());
  return target;
}

/* ------------------------------------------------------------------ */
/* Light, haze and shadow                                              */
/* ------------------------------------------------------------------ */

const SUN_DISTANCE = 700;

export function Atmosphere({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const preset = LIGHTING_PRESETS[world.lighting.preset];
  const quality = useUIStore((s) => s.quality);
  const q = QUALITY_LEVELS[quality];
  const { scene, gl } = useThree();
  const light = useRef<THREE.DirectionalLight>(null);

  const sun = useMemo(() => {
    const el = THREE.MathUtils.degToRad(preset.elevation);
    const az = THREE.MathUtils.degToRad(preset.azimuth);
    return new THREE.Vector3(
      Math.cos(el) * Math.sin(az),
      Math.sin(el),
      Math.cos(el) * Math.cos(az),
    );
  }, [preset]);

  const sky = useMemo(() => createSky(preset, sun, q.clouds, false), [preset, sun, q.clouds]);
  useEffect(() => () => disposeSky(sky), [sky]);

  useEffect(() => {
    const env = createReflections(gl, preset, sun);
    scene.environment = env.texture;
    return () => {
      scene.environment = null;
      env.dispose();
    };
  }, [gl, scene, preset, sun]);

  // Haze is tuned for the invented worlds; a larger real place gets thinner air.
  const thickness = Math.min(1, Math.max(0.42, WORLD_SIZE / gen.size));
  useEffect(() => {
    gl.toneMappingExposure = preset.exposure * world.lighting.exposure;
    scene.environmentIntensity = preset.ambient;
    const fog = new THREE.FogExp2(
      preset.fogColor,
      preset.fogBase * (0.35 + world.lighting.fog * 2.4) * thickness,
    );
    scene.fog = fog;
    scene.background = new THREE.Color(preset.fogColor);
    return () => {
      scene.fog = null;
    };
  }, [gl, scene, preset, world.lighting.exposure, world.lighting.fog, thickness]);

  const raining = world.lighting.preset === 'rain' || world.effects.particles === 'rain';
  const breeze = preset.wind * (raining ? 1.15 : 1);

  // A scene opens in its own light; only later changes of preset fade over.
  useLayoutEffect(() => {
    shared.glow.value = preset.windowGlow;
    shared.wet.value = raining ? 1 : 0;
    shared.wind.value.z = breeze;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const work = useMemo(
    () => ({
      look: new THREE.Vector3(),
      focus: new THREE.Vector3(),
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      radius: 0,
    }),
    [],
  );

  useFrame(({ camera }, rawDelta) => {
    const delta = Math.min(rawDelta, 0.05);
    shared.time.value += delta;
    // Windows and lamps come on over a moment instead of all at once.
    const ease = 1 - Math.exp(-delta * 3);
    shared.glow.value += (preset.windowGlow - shared.glow.value) * ease;
    shared.wet.value += ((raining ? 1 : 0) - shared.wet.value) * ease;
    shared.wind.value.z += (breeze - shared.wind.value.z) * ease;

    sky.position.copy(camera.position);

    const p = camera.position;
    const height = Math.max(1, p.y - gen.heightAt(p.x, p.z));
    camera.getWorldDirection(work.look);

    // A nearer near plane than needed wastes depth precision, and distant road
    // markings start to flicker. Raise it as the camera climbs.
    const lens = camera as THREE.PerspectiveCamera;
    const near = Math.min(5, Math.max(0.2, height * 0.035));
    if (Math.abs(lens.near - near) > near * 0.15) {
      lens.near = near;
      lens.far = 9000;
      lens.updateProjectionMatrix();
    }

    // Spend the shadow map on what is in view: it follows the point the camera
    // looks at and grows with distance, in steps so shadow edges stay still.
    const sunLight = light.current;
    if (!sunLight || !q.shadows) return;
    const distance = Math.min(gen.size * 0.8, height / Math.max(0.1, -work.look.y));
    const wanted = Math.min(gen.size * 0.72, Math.max(55, distance * 0.95));
    if (wanted > work.radius || wanted < work.radius * 0.62) work.radius = wanted * 1.18;
    const { radius } = work;
    work.focus.copy(p).addScaledVector(work.look, distance * 0.9);
    work.focus.y = gen.heightAt(
      THREE.MathUtils.clamp(work.focus.x, -gen.size / 2, gen.size / 2),
      THREE.MathUtils.clamp(work.focus.z, -gen.size / 2, gen.size / 2),
    );
    const texel = (radius * 2) / q.shadowMap;
    work.right.set(sun.z, 0, -sun.x).normalize();
    work.up.crossVectors(sun, work.right);
    for (const axis of [work.right, work.up]) {
      const along = work.focus.dot(axis);
      work.focus.addScaledVector(axis, Math.round(along / texel) * texel - along);
    }
    sunLight.target.position.copy(work.focus);
    sunLight.target.updateMatrixWorld();
    sunLight.position.copy(work.focus).addScaledVector(sun, SUN_DISTANCE);
    const box = sunLight.shadow.camera;
    if (box.right !== radius) {
      box.left = box.bottom = -radius;
      box.right = box.top = radius;
      box.updateProjectionMatrix();
      sunLight.shadow.normalBias = texel * 1.6;
    }
  });

  return (
    <>
      <primitive object={sky} />
      {preset.stars && (
        <Stars radius={900} depth={80} count={2600} factor={5} saturation={0.1} fade speed={0.3} />
      )}
      <directionalLight
        key={`${q.shadowMap}-${q.shadows}`}
        ref={light}
        position={[sun.x * SUN_DISTANCE, sun.y * SUN_DISTANCE, sun.z * SUN_DISTANCE]}
        intensity={preset.sunIntensity}
        color={preset.sunColor}
        castShadow={q.shadows}
        shadow-mapSize-width={q.shadowMap}
        shadow-mapSize-height={q.shadowMap}
        shadow-camera-near={50}
        shadow-camera-far={1500}
        shadow-bias={-0.00004}
      />
      <hemisphereLight
        intensity={preset.ambient * 0.95}
        color={preset.sky ? '#e2e6ea' : preset.background}
        groundColor={preset.sky ? '#77725f' : preset.zenith}
      />
    </>
  );
}
