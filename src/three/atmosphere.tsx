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
import { AIR_GLSL, NOISE_GLSL, UNREFLECTED, air, scene as shared, sunlight } from './shaders';
import { APRON_REACH } from './terrain';

/* ------------------------------------------------------------------ */
/* Sky                                                                 */
/* ------------------------------------------------------------------ */

const CLOUDS_GLSL = /* glsl */ `
${NOISE_GLSL}
${AIR_GLSL}
uniform float uTime; uniform vec3 uWind; uniform vec3 uSun;
uniform float uCover; uniform vec3 uCloudLit; uniform vec3 uCloudShade; uniform float uCloudLight;
uniform vec2 uSkyTone;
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
// The same haze that lies in front of the ground, along a ray that never ends.
vec3 atlasSky(vec3 d, vec3 sky) {
  float above = max(cameraPosition.y - uAir[0].w, 0.0) * uAir[1].w;
  float depth = uAir[2].w * exp(-above) / (uAir[1].w * max(d.y, 0.0005));
  float amount = max(1.0 - exp(-depth), 1.0 - smoothstep(-0.02, 0.15, d.y));
  return mix(atlasClouds(d, sky), atlasHaze(d), amount);
}
`;

// Eyes adapt to blue shade and film does not, so light from the sky loses part of its color.
const SOFTER = `gl_FragColor.rgb = mix(vec3(dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722))), gl_FragColor.rgb, 0.7);`;

/**
 * The sky for a preset: atmospheric scattering when it is clear, a graded dome
 * otherwise, both with drifting clouds. `reflected` makes the copy that lights
 * the scene.
 */
function createSky(
  preset: LightingPresetDef,
  sun: THREE.Vector3,
  clouds: boolean,
  reflected: boolean,
) {
  const uniforms: Record<string, THREE.IUniform> = {
    uAir: air,
    uTime: shared.time,
    uWind: shared.wind,
    uSun: { value: sun },
    uCover: { value: clouds ? preset.clouds : 0 },
    uCloudLit: { value: new THREE.Color(preset.cloudColors[0]) },
    uCloudShade: { value: new THREE.Color(preset.cloudColors[1]) },
    uCloudLight: { value: preset.sky ? 1.9 : 1 },
    uSkyTone: { value: new THREE.Vector2(...(preset.sky?.air ?? [1, 1])) },
  };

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
        `vec3 open = pow(min(retColor, vec3(3.0)), vec3(uSkyTone.x)) * uSkyTone.y;
        gl_FragColor = vec4( atlasSky(direction, open), 1.0 );
        ${reflected ? SOFTER : ''}`,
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
            gl_FragColor = vec4(atlasSky(direction, color), 1.0);
            ${reflected ? SOFTER : ''}
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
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
  // At night other people's windows are the brightest thing there is to mirror.
  const lit = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffb06a').multiplyScalar(preset.windowGlow),
  });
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
    if (preset.windowGlow < 0.5) continue;
    const floor = new THREE.Mesh(block, lit);
    floor.scale.set(tower.scale.x + 0.4, 1.3, tower.scale.z * (0.3 + roll * 0.6));
    floor.position.copy(tower.position);
    floor.position.y += tower.scale.y * (roll * 0.8 - 0.35);
    floor.rotation.y = -a;
    surroundings.add(floor);
  }
  const target = pmrem.fromScene(surroundings, 0.02, 0.1, 3000);
  pmrem.dispose();
  disposeSky(sky);
  ground.geometry.dispose();
  (ground.material as THREE.Material).dispose();
  block.dispose();
  [...tones, lit].forEach((t) => t.dispose());
  return target;
}

/* ------------------------------------------------------------------ */
/* Light, haze and shadow                                              */
/* ------------------------------------------------------------------ */

const FILM_IN = new THREE.Matrix3()
  .set(0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777)
  .invert();
const FILM_OUT = new THREE.Matrix3()
  .set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602)
  .invert();

/**
 * The light that ACES filmic tone mapping turns into this very color. Haze is
 * picked by eye, as it looks on screen, but has to be mixed in before the film.
 */
function unfilmed(color: string, exposure: number): THREE.Color {
  const c = new THREE.Color(color);
  const v = new THREE.Vector3(c.r, c.g, c.b).applyMatrix3(FILM_OUT);
  // The curve is a ratio of two quadratics; this is its inverse.
  const undo = (y: number) => {
    const at = THREE.MathUtils.clamp(y, 0, 0.96);
    const [a, b, d] = [1 - 0.983729 * at, 0.0245786 - 0.432951 * at, -0.000090537 - 0.238081 * at];
    return (-b + Math.sqrt(b * b - 4 * a * d)) / (2 * a);
  };
  v.set(undo(v.x), undo(v.y), undo(v.z)).applyMatrix3(FILM_IN);
  return c.setRGB(...v.toArray()).multiplyScalar(0.6 / exposure);
}

const SUN_DISTANCE = 700;
const CORNERS = [-1, 1].flatMap((x) => [-1, 1].map((y) => [x, y] as const));
/** The next size up on a ladder of box sizes, so shadow edges hold still while the camera moves. */
const rung = (size: number) => 1.14 ** Math.ceil(Math.log(Math.max(12, size)) / Math.log(1.14));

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

  /** Everything that casts a shadow stands between these two heights. */
  const [low, high] = useMemo(() => {
    let [a, b] = [Infinity, -Infinity];
    gen.heights.forEach((h) => {
      if (h < a) a = h;
      if (h > b) b = h;
    });
    b += 18; // trees and lamps
    for (const house of gen.buildings) b = Math.max(b, house.y + house.h);
    return [a, b];
  }, [gen]);

  const sky = useMemo(() => createSky(preset, sun, q.clouds, false), [preset, sun, q.clouds]);
  useEffect(() => () => disposeSky(sky), [sky]);

  // Haze is tuned for the invented worlds; a larger real place gets thinner air.
  const thickness = Math.min(1, Math.max(0.42, WORLD_SIZE / gen.size));
  useLayoutEffect(() => {
    gl.toneMappingExposure = preset.exposure * world.lighting.exposure;
    scene.environmentIntensity = preset.ambient;
    const density = preset.fogBase * (0.35 + world.lighting.fog * 2.4) * thickness;
    scene.fog = new THREE.FogExp2(preset.fogColor, density);
    scene.background = new THREE.Color(preset.fogColor);
    const glow = new THREE.Color(preset.sunColor).multiplyScalar(
      preset.sunIntensity * preset.haze.glow,
    );
    const haze = unfilmed(preset.fogColor, preset.exposure);
    air.value.set([...sun.toArray(), Math.max(low, gen.waterLevel)], 0);
    air.value.set([...glow.toArray(), 1 / preset.haze.height], 4);
    // Nobody mapped what lies around a real place, so the haze takes over sooner.
    const reach = gen.size * (gen.geo ? 1.6 : APRON_REACH);
    air.value.set([...haze.toArray(), density, reach], 8);
    return () => {
      scene.fog = null;
    };
  }, [
    gl,
    scene,
    preset,
    sun,
    low,
    gen.waterLevel,
    gen.size,
    gen.geo,
    world.lighting.exposure,
    world.lighting.fog,
    thickness,
  ]);

  useEffect(() => {
    const env = createReflections(gl, preset, sun);
    scene.environment = env.texture;
    return () => {
      scene.environment = null;
      env.dispose();
    };
  }, [gl, scene, preset, sun]);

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
      ray: new THREE.Vector3(),
      point: new THREE.Vector3(),
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      /** Half the width and height of the sun's shadow box. */
      half: new THREE.Vector2(),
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
    camera.layers.enable(UNREFLECTED);

    const p = camera.position;
    const height = Math.max(1, p.y - gen.heightAt(p.x, p.z));

    // A nearer near plane than needed wastes depth precision, and distant road
    // markings start to flicker. Raise it as the camera climbs.
    const lens = camera as THREE.PerspectiveCamera;
    const near = Math.min(5, Math.max(0.2, height * 0.035));
    if (Math.abs(lens.near - near) > near * 0.15) {
      lens.near = near;
      lens.far = 9000;
      lens.updateProjectionMatrix();
    }

    const sunLight = light.current;
    sunlight.light = q.shadows ? sunLight : null;
    sunlight.beams = preset.beams;
    if (!sunLight || !q.shadows) return;

    // Spend the shadow map on what is in view. The corners of the picture bound
    // it: each is followed through the air between the lowest ground and the
    // highest roof, and the sun's box is drawn around those stretches.
    const edge = gen.size * 0.52;
    const reach = Math.min(gen.size * 1.3, Math.max(210, height * 4.5));
    sunlight.reach = reach;
    const { ray, point, right, up, half } = work;
    right.set(sun.z, 0, -sun.x).normalize();
    up.crossVectors(sun, right);
    let [r0, r1, u0, u1, s0, s1] = [1, -1, 1, -1, 1, -1].map((k) => k * Infinity);
    camera.updateMatrixWorld();
    for (const [x, y] of CORNERS) {
      ray.set(x, y, 0.5).unproject(camera).sub(p).normalize();
      const drop = Math.abs(ray.y) < 1e-4 ? 1e-4 : ray.y;
      const [a, b] = [(low - p.y) / drop, (high - p.y) / drop];
      const from = Math.min(reach, Math.max(0, Math.min(a, b)));
      const to = Math.min(reach, Math.max(from, Math.max(a, b)));
      for (const t of [from, to]) {
        point.copy(p).addScaledVector(ray, t);
        // Beyond the map nothing stands that could cast a shadow.
        point.set(
          THREE.MathUtils.clamp(point.x, -edge, edge),
          THREE.MathUtils.clamp(point.y, low, high),
          THREE.MathUtils.clamp(point.z, -edge, edge),
        );
        r0 = Math.min(r0, point.dot(right));
        r1 = Math.max(r1, point.dot(right));
        u0 = Math.min(u0, point.dot(up));
        u1 = Math.max(u1, point.dot(up));
        s0 = Math.min(s0, point.dot(sun));
        s1 = Math.max(s1, point.dot(sun));
      }
    }
    const fit = (wanted: number, now: number) =>
      wanted > now || wanted < now * 0.72 ? rung(wanted) : now;
    half.set(fit((r1 - r0) / 2, half.x), fit((u1 - u0) / 2, half.y));
    const snap = (v: number, size: number) => {
      const step = (size * 2) / q.shadowMap;
      return Math.round(v / step) * step;
    };
    // Toward the sun there is room for whatever throws its shadow into the picture.
    const above = s1 + Math.min(gen.size, (high - low) / Math.max(0.05, sun.y)) + 5;
    sunLight.position
      .set(0, 0, 0)
      .addScaledVector(right, snap((r0 + r1) / 2, half.x))
      .addScaledVector(up, snap((u0 + u1) / 2, half.y))
      .addScaledVector(sun, above);
    sunLight.target.position.copy(sunLight.position).addScaledVector(sun, -SUN_DISTANCE);
    sunLight.target.updateMatrixWorld();
    const { shadow } = sunLight;
    const depth = above - s0 + 5;
    Object.assign(shadow.camera, {
      left: -half.x,
      right: half.x,
      bottom: -half.y,
      top: half.y,
      near: 0,
      far: depth,
    });
    shadow.camera.updateProjectionMatrix();
    shadow.normalBias = Math.max(half.x, half.y) * (3 / q.shadowMap);
    shadow.bias = -0.05 / depth;
  });
  useEffect(
    () => () => {
      sunlight.light = null;
    },
    [],
  );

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
      />
      <hemisphereLight
        intensity={preset.shade[2]}
        color={preset.shade[0]}
        groundColor={preset.shade[1]}
      />
    </>
  );
}
