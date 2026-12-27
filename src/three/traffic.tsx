'use client';

import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { QUALITY_LEVELS } from '@/config/constants';
import { drivesOnLeft } from '@/lib/geo';
import { mulberry32 } from '@/lib/rng';
import { Pedestrians, Traffic, buildLanes } from '@/lib/traffic';
import { UNPAVED_STYLES } from '@/lib/worldgen/city';
import { roadSurface } from '@/lib/worldgen/road-profile';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { NO_BEAMS, UNREFLECTED, after, detailMaterial, patch, scene } from './shaders';
import { GAIT_GLSL, KINDS, RIDE_GLSL, WHEEL_RADIUS, person, vehicle } from './traffic-geometry';

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

/** Lets a shader function move every vertex, and its normal along with it. */
function moving<T extends THREE.Material>(material: T, code: string, move: string, extra = ''): T {
  return patch(material, move, (shader) => {
    shader.vertexShader = after(shader.vertexShader, 'common', code);
    shader.vertexShader = after(
      shader.vertexShader,
      'beginnormal_vertex',
      `vec3 unmoved = position; ${move}(unmoved, objectNormal);`,
    );
    shader.vertexShader = after(
      shader.vertexShader,
      'begin_vertex',
      `vec3 facing = normal; ${move}(transformed, facing);\n${extra}`,
    );
  });
}

const riding = (material: THREE.MeshStandardMaterial) =>
  moving(
    material,
    RIDE_GLSL,
    'atlasRide',
    /* glsl */ `
    // Spokes blur into a disc at speed, or they would seem to turn backwards.
    if (aPart.w > 0.5 && aPart.w < 2.5 && aSurface.y > 0.5)
      vColor.rgb = mix(vColor.rgb, vec3(0.22), smoothstep(4.0, 9.0, aDrive.z));
    if (aPart.w > 2.5) vColor.rgb *= 1.0 + 3.0 * aDrive.w;`,
  );

const walking = (material: THREE.MeshStandardMaterial) =>
  moving(
    material,
    GAIT_GLSL,
    'atlasPose',
    /* glsl */ `
    // One dye for the jacket; the rest differs from person to person too.
    float own = fract(aGait.y * (7.0 + 6.0 * aBone.z));
    if (aBone.z > 2.5) vColor.rgb *= mix(0.6, 7.0, own * own * own);
    else if (aBone.z > 1.5) vColor.rgb *= mix(vec3(0.3, 0.25, 0.23), vec3(1.55, 1.65, 1.8), own);
    else if (aBone.z > 0.5) vColor.rgb *= mix(vec3(0.5, 0.55, 0.8), vec3(3.2, 2.7, 1.9), own * own);`,
  );

const BEAM_LENGTH = 20;
const NO_CAMERA = new THREE.Camera();

/**
 * Headlights, drawn from above into a small picture that travels with the
 * camera. Every material that street lamps light reads it, so the beams follow
 * the road over bumps and curbs and fall on whoever crosses in front of them.
 */
class Headlights {
  private readonly target = new THREE.WebGLRenderTarget(640, 640, {
    type: THREE.HalfFloatType,
    format: THREE.RedFormat,
    depthBuffer: false,
  });
  private readonly pool = new THREE.PlaneGeometry(9, BEAM_LENGTH)
    .rotateX(-Math.PI / 2)
    .translate(0, 0, BEAM_LENGTH / 2);
  private readonly material = new THREE.ShaderMaterial({
    uniforms: { uBeamsAt: scene.beamsAt },
    vertexShader: `
      varying vec2 vSpot;
      uniform vec3 uBeamsAt;
      void main() {
        vSpot = position.xz;
        vec2 at = (instanceMatrix * vec4(position, 1.0)).xz;
        gl_Position = vec4((at - uBeamsAt.xy) * uBeamsAt.z * 2.0, 0.0, 1.0);
      }`,
    fragmentShader: `
      varying vec2 vSpot;
      void main() {
        // Two lamps whose light widens and thins out ahead of the bumper.
        vec2 aside = (vSpot.x + vec2(-0.62, 0.62)) / (0.5 + 0.13 * vSpot.y);
        float light = dot(exp(-aside * aside), vec2(1.0)) * smoothstep(0.0, 2.4, vSpot.y);
        gl_FragColor = vec4(light * pow(max(1.0 - vSpot.y / ${BEAM_LENGTH}.0, 0.0), 1.5) * 1.5);
      }`,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.AdditiveBlending,
  });
  private readonly scene = new THREE.Scene();
  readonly pools: THREE.InstancedMesh;
  private readonly ahead = new THREE.Vector3();

  constructor(cars: number) {
    this.pools = new THREE.InstancedMesh(this.pool, this.material, cars);
    this.pools.frustumCulled = false;
    this.scene.add(this.pools);
  }

  draw(gl: THREE.WebGLRenderer, camera: THREE.Camera, gen: GeneratedWorld) {
    const at = scene.beamsAt.value;
    if (scene.glow.value < 0.41) {
      at.z = 0;
      return;
    }
    // As wide as what the camera sees well, and most of it in front of it.
    const { x, y, z } = camera.position;
    const width = THREE.MathUtils.clamp((y - gen.heightAt(x, z)) * 5, 190, gen.size * 1.2);
    const texel = width / this.target.width;
    camera
      .getWorldDirection(this.ahead)
      .setY(0)
      .normalize()
      .multiplyScalar(width * 0.34);
    const snap = (v: number) => Math.round(v / texel) * texel;
    at.set(snap(x + this.ahead.x), snap(z + this.ahead.z), 1 / width);
    this.pools.instanceMatrix.needsUpdate = true;
    const before = gl.getRenderTarget();
    gl.setRenderTarget(this.target);
    gl.clear();
    gl.render(this.scene, NO_CAMERA);
    gl.setRenderTarget(before);
    scene.beams.value = this.target.texture;
  }

  dispose() {
    scene.beams.value = NO_BEAMS;
    scene.beamsAt.value.z = 0;
    [this.target, this.pool, this.material, this.pools].forEach((r) => r.dispose());
  }
}

/* ------------------------------------------------------------------ */

const PAINTS = [
  '#e9eaea',
  '#e9eaea',
  '#1b1d20',
  '#1b1d20',
  '#8c9196',
  '#5d6267',
  '#b9bdc0',
  '#24364d',
  '#6d1f1c',
  '#2f4a3d',
  '#c8b691',
];
const SHIRTS = [
  '#d8d4ca',
  '#3c5068',
  '#7d3b34',
  '#4d5a46',
  '#c9a35c',
  '#22262b',
  '#8fa1ad',
  '#a8a39a',
];

const kindOf = (length: number) => (length > 8 ? 2 : length > 5 ? 1 : 0);

export function StreetLife({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const quality = useUIStore((s) => s.quality);
  const { cars: carLimit, people: peopleLimit } = QUALITY_LEVELS[quality];
  const paved = !UNPAVED_STYLES.has(world.city.style);
  const waterEnabled = world.water.enabled;
  const sidewalks = world.roads.sidewalks;

  const life = useMemo(() => {
    const surface = roadSurface(gen, waterEnabled);
    const left = drivesOnLeft(gen.geo?.countryCode);
    // Towns with earth streets predate the car.
    const traffic = new Traffic(paved ? buildLanes(gen, surface, left) : [], paved ? carLimit : 0);
    const people = new Pedestrians(surface, peopleLimit, { sidewalks, paved });
    return { traffic, people };
  }, [gen, waterEnabled, sidewalks, paved, carLimit, peopleLimit]);

  const assets = useMemo(
    () => ({
      bodies: KINDS.map(vehicle),
      person: person(),
      paint: riding(detailMaterial()),
      cloth: walking(detailMaterial()),
      // Their shadows walk too.
      shade: moving(
        new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }),
        GAIT_GLSL,
        'atlasPose',
      ),
    }),
    [],
  );
  useEffect(
    () => () => {
      assets.bodies.forEach((g) => g.dispose());
      const { person, paint, cloth, shade } = assets;
      [person, paint, cloth, shade].forEach((r) => r.dispose());
    },
    [assets],
  );

  const vehicles = useRef<(THREE.InstancedMesh | null)[]>([]);
  const walkers = useRef<THREE.InstancedMesh>(null);

  const slots = useMemo(() => {
    const counts = [0, 0, 0];
    return life.traffic.cars.map((car) => {
      const kind = kindOf(car.length);
      return { kind, index: counts[kind]++ };
    });
  }, [life]);
  const counts = useMemo(
    () => KINDS.map((_, k) => slots.filter((s) => s.kind === k).length),
    [slots],
  );
  /** What the shaders need to know about each car and each person. */
  const motion = useMemo(() => {
    const per = (n: number, size: number) => {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(n * size), size);
      attribute.usage = THREE.DynamicDrawUsage;
      return attribute;
    };
    const walkers = life.people.walkers.length;
    return {
      cars: counts.map((n) => ({ aDrive: per(n, 4), aLean: per(n, 2) })),
      people: { aLeft: per(walkers, 4), aRight: per(walkers, 4), aGait: per(walkers, 2) },
    };
  }, [counts, life]);

  const headlights = useMemo(
    () => (slots.length ? new Headlights(slots.length) : null),
    [slots.length],
  );
  useEffect(() => () => headlights?.dispose(), [headlights]);

  // Paint jobs and clothes are fixed for as long as this crowd exists.
  useEffect(() => {
    const color = new THREE.Color();
    const rng = mulberry32(3);
    slots.forEach(({ kind, index }) => {
      const palette = kind === 2 ? ['#2f6b4f', '#b23a2e', '#e4e1d8', '#2d4f7c'] : PAINTS;
      vehicles.current[kind]?.setColorAt(
        index,
        color.set(palette[Math.floor(rng() * palette.length)]),
      );
    });
    vehicles.current.forEach((mesh) => {
      if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
    });
    life.people.walkers.forEach((_, i) =>
      walkers.current?.setColorAt(i, color.set(SHIRTS[Math.floor(rng() * SHIRTS.length)])),
    );
    if (walkers.current?.instanceColor) walkers.current.instanceColor.needsUpdate = true;
  }, [slots, life]);

  const scratch = useMemo(
    () => ({
      front: new THREE.Vector3(),
      rear: new THREE.Vector3(),
      at: new THREE.Vector3(),
      size: new THREE.Vector3(),
      turn: new THREE.Quaternion(),
      euler: new THREE.Euler(0, 0, 0, 'YXZ'),
      matrix: new THREE.Matrix4(),
    }),
    [],
  );

  useFrame(({ gl, camera }, delta) => {
    const dt = Math.min(delta, 0.05);
    const { front, rear, at, size, turn, euler, matrix } = scratch;
    const { traffic, people } = life;
    traffic.step(dt);
    traffic.cars.forEach((car, i) => {
      const { kind, index } = slots[i];
      const mesh = vehicles.current[kind];
      if (!mesh) return;
      const axle = car.length * 0.3;
      traffic.pointAt(car, axle, front);
      traffic.pointAt(car, -axle, rear);
      at.addVectors(front, rear).multiplyScalar(0.5);
      const flat = Math.hypot(front.x - rear.x, front.z - rear.z) || 1;
      euler.set(
        -Math.atan2(front.y - rear.y, flat),
        Math.atan2(front.x - rear.x, front.z - rear.z),
        0,
      );
      turn.setFromEuler(euler);
      const { aDrive, aLean } = motion.cars[kind];
      const wheels = (car.rolled / WHEEL_RADIUS[kind]) % (Math.PI * 2);
      aDrive.setXYZW(index, wheels, car.steer, car.v, car.braking ? 1 : 0);
      aLean.setXY(index, car.dive, car.lean);
      const p = car.presence;
      matrix.compose(at, turn, size.setScalar(Math.max(1e-4, p * p * (3 - 2 * p))));
      mesh.setMatrixAt(index, matrix);
      at.x += (Math.sin(euler.y) * car.length) / 2;
      at.z += (Math.cos(euler.y) * car.length) / 2;
      headlights?.pools.setMatrixAt(i, matrix.compose(at, turn, size));
    });
    vehicles.current.forEach((mesh) => mesh && (mesh.instanceMatrix.needsUpdate = true));
    for (const { aDrive, aLean } of motion.cars) aDrive.needsUpdate = aLean.needsUpdate = true;
    headlights?.draw(gl, camera, gen);

    people.step(dt);
    if (walkers.current) {
      const { aLeft, aRight, aGait } = motion.people;
      people.walkers.forEach((w, i) => {
        const heading = people.poseAt(w, dt, at);
        turn.setFromEuler(euler.set(0, heading, 0));
        const tall = 0.94 + w.look * 0.12;
        walkers.current!.setMatrixAt(i, matrix.compose(at, turn, size.setScalar(tall)));
        // Where the feet stand in the world, seen from the body.
        const [sin, cos] = [Math.sin(heading) / tall, Math.cos(heading) / tall];
        w.feet.forEach((foot, k) => {
          const [dx, dz] = [foot.x - at.x, foot.z - at.z];
          const [aside, ahead] = [dx * cos - dz * sin, dx * sin + dz * cos];
          (k ? aRight : aLeft).setXYZW(i, aside, (foot.y - at.y) / tall, ahead, foot.tilt);
        });
        aGait.setXY(i, w.phase, w.look);
      });
      walkers.current.instanceMatrix.needsUpdate = true;
      aLeft.needsUpdate = aRight.needsUpdate = aGait.needsUpdate = true;
    }
  });

  return (
    <group name="street-life" userData={{ helper: true }}>
      {KINDS.map((kind, k) =>
        counts[k] > 0 ? (
          <instancedMesh
            key={`${kind}-${counts[k]}`}
            ref={(mesh) => {
              vehicles.current[k] = mesh;
            }}
            args={[assets.bodies[k], assets.paint, counts[k]]}
            castShadow
            receiveShadow
            frustumCulled={false}
          >
            {Object.entries(motion.cars[k]).map(([name, values]) => (
              <primitive key={name} object={values} attach={`geometry-attributes-${name}`} />
            ))}
          </instancedMesh>
        ) : null,
      )}
      {life.people.walkers.length > 0 && (
        <instancedMesh
          key={`people-${life.people.walkers.length}`}
          ref={walkers}
          args={[assets.person, assets.cloth, life.people.walkers.length]}
          customDepthMaterial={assets.shade}
          layers={UNREFLECTED}
          castShadow
          frustumCulled={false}
        >
          {Object.entries(motion.people).map(([name, values]) => (
            <primitive key={name} object={values} attach={`geometry-attributes-${name}`} />
          ))}
        </instancedMesh>
      )}
    </group>
  );
}
