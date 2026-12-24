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
import { MeshBuilder, rgb, type Rgb, type Vec3 } from './mesh-builder';
import { detailMaterial, patch, scene } from './shaders';

/* ------------------------------------------------------------------ */
/* Bodies                                                              */
/* ------------------------------------------------------------------ */

const PAINT = rgb('#ffffff');
const GLASS = rgb('#1b2226');
const TRIM = rgb('#1d1f21');
const TYRE = rgb('#17181a');
const RIM = rgb('#a5a9ac');
const HEAD = rgb('#fff1d8');
const TAIL = rgb('#e0231a');

/** One slice through a car body: distance along it, half width, underside, shoulder. */
type Slice = [z: number, half: number, low: number, high: number];

function shell(m: MeshBuilder, slices: Slice[]) {
  const ring = ([z, w, low, high]: Slice): Vec3[] => {
    const side = (s: number): Vec3[] => [
      [s * w * 0.9, low, z],
      [s * w, low + (high - low) * 0.28, z],
      [s * w, high - (high - low) * 0.2, z],
      [s * w * 0.9, high, z],
    ];
    return [...side(1), ...side(-1).reverse()];
  };
  const rings = slices.map(ring);
  for (let i = 0; i + 1 < rings.length; i++)
    for (let k = 0; k < 8; k++) {
      const [a, b] = [rings[i], rings[i + 1]];
      const n = (k + 1) % 8;
      const outward: Vec3 = [
        a[k][0] + a[n][0],
        (a[k][1] + a[n][1]) / 2 - (a[1][1] + a[2][1]) / 2,
        0,
      ];
      m.facing(a[k], b[k], b[n], a[n], k === 3 ? [0, 1, 0] : k === 7 ? [0, -1, 0] : outward, PAINT);
    }
  for (const [r, dir] of [
    [rings[0], -1],
    [rings[rings.length - 1], 1],
  ] as const) {
    m.facing(r[0], r[1], r[6], r[7], [0, 0, dir], PAINT);
    m.facing(r[1], r[2], r[5], r[6], [0, 0, dir], PAINT);
    m.facing(r[2], r[3], r[4], r[5], [0, 0, dir], PAINT);
  }
}

function wheel(m: MeshBuilder, x: number, z: number, r: number) {
  const segments = 12;
  const out = Math.sign(x);
  for (let i = 0; i < segments; i++) {
    const [a, b] = [(i / segments) * Math.PI * 2, ((i + 1) / segments) * Math.PI * 2];
    const p = (t: number, k: number, dx: number): Vec3 => [
      x + dx,
      r + Math.sin(t) * r * k,
      z + Math.cos(t) * r * k,
    ];
    m.material(0.9);
    m.facing(
      p(a, 1, -0.1),
      p(b, 1, -0.1),
      p(b, 1, 0.1),
      p(a, 1, 0.1),
      [0, Math.sin((a + b) / 2), Math.cos((a + b) / 2)],
      TYRE,
    );
    m.facing(
      p(a, 1, out * 0.1),
      p(b, 1, out * 0.1),
      p(b, 0.62, out * 0.1),
      p(a, 0.62, out * 0.1),
      [out, 0, 0],
      TYRE,
    );
    m.material(0.35, 0.8);
    m.facing(
      p(a, 0.62, out * 0.09),
      p(b, 0.62, out * 0.09),
      p(b, 0.02, out * 0.07),
      p(a, 0.02, out * 0.07),
      [out, 0, 0],
      i % 2 ? RIM : ([RIM[0] * 0.6, RIM[1] * 0.6, RIM[2] * 0.6] as Rgb),
    );
  }
}

/** Roof and glass above the shoulder line. */
function cabin(
  m: MeshBuilder,
  c: {
    front: number;
    screen: number;
    rear: number;
    tail: number;
    base: number;
    roof: number;
    half: number;
  },
) {
  const { front, screen, rear, tail, base, roof, half } = c;
  const top = half * 0.8;
  const b = (z: number, s: number): Vec3 => [s * half * 0.9, base, z];
  const t = (z: number, s: number): Vec3 => [s * top, roof, z];
  m.material(0.06, 0.5);
  m.facing(b(front, -1), b(front, 1), t(screen, 1), t(screen, -1), [0, 0.5, 1], GLASS);
  m.facing(b(tail, -1), b(tail, 1), t(rear, 1), t(rear, -1), [0, 0.5, -1], GLASS);
  for (const s of [-1, 1])
    m.facing(b(tail, s), b(front, s), t(screen, s), t(rear, s), [s, 0.3, 0], GLASS);
  m.material(0.32, 0.35, 0, 1);
  m.facing(t(rear, -1), t(rear, 1), t(screen, 1), t(screen, -1), [0, 1, 0], PAINT);
  // Pillars and roof rails frame the glass.
  for (const s of [-1, 1]) {
    const rail = (p: Vec3, q: Vec3, w: number) => {
      const lift = (v: Vec3, dy: number): Vec3 => [v[0] + s * 0.012, v[1] + dy, v[2]];
      m.facing(lift(p, 0), lift(q, 0), lift(q, w), lift(p, w), [s, 0.3, 0], PAINT);
    };
    rail([s * top, roof - 0.07, rear], [s * top, roof - 0.07, screen], 0.07);
    const mid = (front + tail) / 2;
    m.facing(
      [s * half * 0.905, base, mid - 0.05],
      [s * half * 0.905, base, mid + 0.05],
      [s * top * 1.01, roof, mid + 0.05],
      [s * top * 1.01, roof, mid - 0.05],
      [s, 0.3, 0],
      TRIM,
    );
  }
}

function carBody(kind: 'car' | 'van' | 'bus'): THREE.BufferGeometry {
  const m = new MeshBuilder({ surface: true });
  const paint = () => m.material(0.3, 0.35, 0, 1);
  const lights = (z: number, half: number, y: number, back: number) => {
    for (const s of [-1, 1]) {
      m.material(0.2, 0, 7);
      m.box(s * half * 0.72, y, z, half * 0.34, 0.13, 0.05, HEAD);
      m.material(0.35, 0, 2.6);
      m.box(s * half * 0.76, y + 0.12, back, half * 0.26, 0.14, 0.05, TAIL);
    }
  };
  if (kind === 'car') {
    paint();
    shell(m, [
      [-2.2, 0.74, 0.42, 0.8],
      [-2.08, 0.86, 0.3, 0.92],
      [-1.5, 0.9, 0.24, 0.96],
      [0.2, 0.91, 0.22, 0.93],
      [1.15, 0.9, 0.22, 0.88],
      [1.85, 0.86, 0.26, 0.76],
      [2.12, 0.78, 0.32, 0.68],
      [2.2, 0.64, 0.4, 0.6],
    ]);
    cabin(m, {
      front: 1.02,
      screen: 0.32,
      rear: -0.98,
      tail: -1.72,
      base: 0.92,
      roof: 1.44,
      half: 0.9,
    });
    lights(2.14, 0.82, 0.55, -2.2);
    for (const x of [-0.8, 0.8]) for (const z of [-1.34, 1.36]) wheel(m, x, z, 0.33);
  } else if (kind === 'van') {
    paint();
    shell(m, [
      [-2.62, 0.9, 0.42, 1.12],
      [-2.5, 0.98, 0.32, 1.14],
      [0.6, 0.98, 0.28, 1.12],
      [1.7, 0.96, 0.28, 1.06],
      [2.4, 0.9, 0.34, 0.92],
      [2.62, 0.76, 0.42, 0.78],
    ]);
    cabin(m, {
      front: 1.75,
      screen: 1.0,
      rear: -2.35,
      tail: -2.52,
      base: 1.1,
      roof: 1.98,
      half: 0.98,
    });
    lights(2.56, 0.9, 0.68, -2.62);
    for (const x of [-0.87, 0.87]) for (const z of [-1.6, 1.72]) wheel(m, x, z, 0.37);
  } else {
    paint();
    m.box(0, 0.42, 0, 2.5, 0.95, 10.4, PAINT);
    m.box(0, 2.45, 0, 2.5, 0.55, 10.4, PAINT);
    m.material(0.08, 0.5, 0.5);
    m.box(0, 1.37, 0, 2.46, 1.08, 10.36, mixGlass());
    m.material(0.6);
    for (const s of [-1, 1])
      for (let k = 0; k <= 7; k++)
        m.box(s * 1.235, 1.37, -5.1 + k * 1.46, 0.04, 1.08, 0.14, TRIM, s > 0 ? '+x' : '-x');
    m.material(0.5, 0.3);
    m.box(0, 3, -1, 1.7, 0.26, 3.4, rgb('#d9dbdb'));
    lights(5.2, 1.2, 0.62, -5.22);
    m.material(0.4, 0, 2.2);
    m.box(0, 2.58, 5.21, 1.6, 0.28, 0.03, rgb('#ffb23e'), '+z');
    for (const x of [-1.12, 1.12]) for (const z of [-3.1, 3.3]) wheel(m, x, z, 0.48);
  }
  return m.build();
}
const mixGlass = () => rgb('#3a4246');

/** A walking figure. `aLimb` holds each part's pivot height and swing. */
function personBody(): THREE.BufferGeometry {
  const m = new MeshBuilder({ surface: true });
  const limbs: number[] = [];
  let at = 0;
  const part = (pivot: number, swing: number, draw: () => void) => {
    draw();
    const total = m.size;
    for (; at < total; at++) limbs.push(pivot, swing);
  };
  const skin = rgb('#a97755');
  const cloth = rgb('#3b4048');
  part(0, 0, () => {
    m.material(0.9, 0, 0, 1);
    m.cylinder(0, 0.88, 0, 0.155, 0.2, 0.52, PAINT, 8);
    m.material(0.7);
    m.cylinder(0, 1.4, 0, 0.055, 0.05, 0.08, skin, 6, false);
    m.cylinder(0, 1.47, 0, 0.075, 0.1, 0.12, skin, 8, false);
    m.material(0.95);
    m.cylinder(0, 1.58, 0, 0.108, 0.06, 0.12, rgb('#231a14'), 8);
  });
  for (const s of [-1, 1]) {
    part(0.9, s * 0.5, () => {
      m.material(0.92);
      m.cylinder(s * 0.085, 0.08, 0, 0.058, 0.088, 0.84, cloth, 6, false);
      m.box(s * 0.085, 0, 0.045, 0.1, 0.09, 0.26, rgb('#1c1b1a'));
    });
    part(1.36, -s * 0.42, () => {
      m.material(0.9, 0, 0, 1);
      m.cylinder(s * 0.235, 1.06, 0, 0.042, 0.055, 0.32, PAINT, 6);
      m.material(0.75);
      m.cylinder(s * 0.235, 0.8, 0.02, 0.034, 0.04, 0.27, skin, 6);
    });
  }
  const g = m.build();
  g.setAttribute('aLimb', new THREE.Float32BufferAttribute(limbs, 2));
  return g;
}

const BEAM_LENGTH = 11;

/** What headlights throw on the road: narrow and bright at the bumper, wide and faint ahead. */
function beamFootprint(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(2, BEAM_LENGTH, 8, 10).rotateX(-Math.PI / 2);
  const at = g.attributes.position as THREE.BufferAttribute;
  const light = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) {
    const side = at.getX(i);
    const ahead = at.getZ(i) / BEAM_LENGTH + 0.5;
    at.setX(i, side * (0.8 + 1.7 * ahead));
    light.fill((1 - ahead) ** 1.4 * (1 - side * side), i * 3, i * 3 + 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(light, 3));
  return g;
}

const walking = (material: THREE.MeshStandardMaterial) =>
  patch(material, 'walk', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec2 aLimb; attribute float aStride;',
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        float swing = sin(aStride) * aLimb.y;
        vec3 fromJoint = transformed - vec3(0.0, aLimb.x, 0.0);
        transformed = vec3(
          fromJoint.x,
          aLimb.x + fromJoint.y * cos(swing) - fromJoint.z * sin(swing),
          fromJoint.y * sin(swing) + fromJoint.z * cos(swing));
        transformed.y += 0.025 * abs(cos(aStride));`,
      );
  });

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

const KINDS = ['car', 'van', 'bus'] as const;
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
      bodies: KINDS.map(carBody),
      person: personBody(),
      paint: detailMaterial(),
      cloth: walking(detailMaterial()),
      beam: beamFootprint(),
      light: new THREE.MeshBasicMaterial({
        vertexColors: true,
        color: '#ffe6bd',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
        fog: false,
      }),
    }),
    [],
  );
  useEffect(
    () => () => {
      assets.bodies.forEach((g) => g.dispose());
      [assets.person, assets.paint, assets.cloth, assets.beam, assets.light].forEach((r) =>
        r.dispose(),
      );
    },
    [assets],
  );

  const vehicles = useRef<(THREE.InstancedMesh | null)[]>([]);
  const beams = useRef<THREE.InstancedMesh>(null);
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
  const strides = useMemo(
    () =>
      new THREE.InstancedBufferAttribute(
        new Float32Array(Math.max(1, life.people.walkers.length)),
        1,
      ),
    [life],
  );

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

  useFrame((_, delta) => {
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
      // Weight shifts back when pulling away and forward under braking.
      const pitch =
        -Math.atan2(front.y - rear.y, flat) - THREE.MathUtils.clamp(car.a, -5, 3) * 0.006;
      euler.set(pitch, Math.atan2(front.x - rear.x, front.z - rear.z), 0);
      turn.setFromEuler(euler);
      const p = car.presence;
      matrix.compose(at, turn, size.setScalar(Math.max(1e-4, p * p * (3 - 2 * p))));
      mesh.setMatrixAt(index, matrix);
      if (beams.current) {
        const reach = (car.length + BEAM_LENGTH) / 2;
        at.x += Math.sin(euler.y) * reach;
        at.z += Math.cos(euler.y) * reach;
        at.y += 0.06 + ((front.y - rear.y) / flat) * reach;
        matrix.compose(at, turn, size);
        beams.current.setMatrixAt(i, matrix);
      }
    });
    vehicles.current.forEach((mesh) => mesh && (mesh.instanceMatrix.needsUpdate = true));
    if (beams.current) beams.current.instanceMatrix.needsUpdate = true;
    assets.light.opacity = Math.max(0, Math.min(1, (scene.glow.value - 0.4) / 0.9)) * 0.5;
    assets.light.visible = assets.light.opacity > 0.01;

    people.step(dt);
    if (walkers.current) {
      size.setScalar(1);
      people.walkers.forEach((w, i) => {
        euler.set(0, people.poseAt(w, dt, at), 0);
        turn.setFromEuler(euler);
        size.setScalar(0.94 + w.look * 0.12);
        walkers.current!.setMatrixAt(i, matrix.compose(at, turn, size));
        strides.setX(i, w.walked * 4.4); // one full stride every 1.4 m
      });
      walkers.current.instanceMatrix.needsUpdate = true;
      strides.needsUpdate = true;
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
          />
        ) : null,
      )}
      {slots.length > 0 && (
        <instancedMesh
          key={`beams-${slots.length}`}
          ref={beams}
          args={[assets.beam, assets.light, slots.length]}
          frustumCulled={false}
        />
      )}
      {life.people.walkers.length > 0 && (
        <instancedMesh
          key={`people-${life.people.walkers.length}`}
          ref={walkers}
          args={[assets.person, assets.cloth, life.people.walkers.length]}
          castShadow
          frustumCulled={false}
        >
          <primitive object={strides} attach="geometry-attributes-aStride" />
        </instancedMesh>
      )}
    </group>
  );
}
