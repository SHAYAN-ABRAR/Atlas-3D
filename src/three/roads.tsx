'use client';

import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { UNPAVED_STYLES } from '@/lib/worldgen/city';
import { drivesOnLeft } from '@/lib/geo';
import type { BuildingStyle, GeneratedWorld, WorldState } from '@/types/world';
import { MeshBuilder, rgb } from './mesh-builder';
import { buildRoadMeshes, type Lamp } from './road-geometry';
import { detailMaterial, pavementShader, scene } from './shaders';
import { createSurface, disposeTextures } from './textures';

/** Asphalt tone per style; unpaved streets take the color of their soil. */
const PAVEMENT: Record<BuildingStyle, string> = {
  modern: '#747474',
  cyberpunk: '#4d4e55',
  industrial: '#7b7975',
  japanese: '#6f6f70',
  medieval: '#c9bda4',
  nordic: '#b9ae98',
};

const RELIEF = new THREE.Vector2(0.7, 0.7);

export function Roads({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const paved = !UNPAVED_STYLES.has(world.city.style);
  const meshes = useMemo(
    () => buildRoadMeshes(gen, world, drivesOnLeft(gen.geo?.countryCode)),
    // Only these parts of the world change what is built.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gen, world.water.enabled, world.roads.sidewalks, world.city.style],
  );
  const ground = useMemo(() => createSurface(paved ? 'asphalt' : 'dirt'), [paved]);
  const pavers = useMemo(() => createSurface('sidewalk'), []);
  const structure = useMemo(() => detailMaterial(), []);
  const wet = world.lighting.preset === 'rain' || world.effects.particles === 'rain';

  useEffect(
    () => () => {
      [meshes.pavement, meshes.walks, meshes.paint, meshes.structure].forEach((g) => g?.dispose());
    },
    [meshes],
  );
  useEffect(() => () => disposeTextures(ground), [ground]);
  useEffect(() => () => disposeTextures(pavers), [pavers]);
  useEffect(() => () => structure.dispose(), [structure]);

  if (!meshes.pavement) return null;

  return (
    <group name="roads">
      <mesh name="pavement" geometry={meshes.pavement} receiveShadow>
        <meshStandardMaterial
          key={paved ? 'asphalt' : 'dirt'}
          color={PAVEMENT[world.city.style]}
          map={ground.map}
          normalMap={ground.normal}
          normalScale={RELIEF}
          roughnessMap={ground.orm}
          roughness={wet ? (paved ? 0.42 : 0.8) : 1}
          metalness={0.02}
          onBeforeCompile={pavementShader}
          customProgramCacheKey={() => 'atlas-pavement'}
        />
      </mesh>
      {meshes.walks && (
        <mesh name="sidewalks" geometry={meshes.walks} receiveShadow>
          <meshStandardMaterial
            vertexColors
            map={pavers.map}
            normalMap={pavers.normal}
            aoMap={pavers.orm}
            roughnessMap={pavers.orm}
            roughness={wet ? 0.55 : 1}
            metalness={0}
          />
        </mesh>
      )}
      {meshes.paint && (
        <mesh name="road-markings" geometry={meshes.paint} receiveShadow>
          <meshStandardMaterial
            vertexColors
            map={ground.map}
            color="#ffffff"
            roughness={wet ? 0.35 : 0.72}
            metalness={0}
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-6}
          />
        </mesh>
      )}
      {meshes.structure && (
        <mesh
          name="bridges"
          geometry={meshes.structure}
          material={structure}
          castShadow
          receiveShadow
        />
      )}
      {meshes.lamps.length > 0 && <StreetLamps lamps={meshes.lamps} gen={gen} />}
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* Street lamps                                                        */
/* ------------------------------------------------------------------ */

function lampGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder({ surface: true });
  const steel = rgb('#565b5e');
  m.material(0.45, 0.7);
  m.cylinder(0, 0, 0, 0.17, 0.15, 0.5, steel, 8);
  m.cylinder(0, 0.5, 0, 0.085, 0.06, 6.6, steel, 8, false);
  m.box(0, 7.02, 0.75, 0.07, 0.07, 1.6, steel);
  m.box(0, 7, 1.75, 0.26, 0.1, 0.7, steel);
  m.material(0.4, 0, 6);
  m.box(0, 6.965, 1.75, 0.2, 0.035, 0.58, rgb('#ffdca8'), '-y+x-x+z-z');
  return m.build();
}

/** A soft round falloff for light that lands on the ground. */
export function createLightPool(): THREE.DataTexture {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const r = Math.min(1, Math.hypot(x - (n - 1) / 2, y - (n - 1) / 2) / ((n - 1) / 2));
      const v = Math.round(255 * (1 - r * r) ** 4);
      data.set([v, v, v, 255], (y * n + x) * 4);
    }
  const texture = new THREE.DataTexture(data, n, n);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const POOL_RADIUS = 11;

function StreetLamps({ lamps, gen }: { lamps: Lamp[]; gen: GeneratedWorld }) {
  const posts = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(lampGeometry, []);
  const material = useMemo(() => detailMaterial(), []);
  const falloff = useMemo(createLightPool, []);

  // Light pools follow the ground, so they need no real light sources.
  const pools = useMemo(() => {
    const position: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    const n = 5;
    for (const lamp of lamps) {
      const cx = lamp.x + Math.sin(lamp.rotation) * 1.8;
      const cz = lamp.z + Math.cos(lamp.rotation) * 1.8;
      const first = position.length / 3;
      for (let j = 0; j <= n; j++)
        for (let i = 0; i <= n; i++) {
          const x = cx + (i / n - 0.5) * 2 * POOL_RADIUS;
          const z = cz + (j / n - 0.5) * 2 * POOL_RADIUS;
          // The ground is cut a little below streets, and light has to clear the sidewalk too.
          position.push(x, Math.max(gen.heightAt(x, z) + 0.45, lamp.y - 1.5), z);
          uv.push(i / n, j / n);
        }
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const a = first + j * (n + 1) + i;
          index.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(index);
    return g;
  }, [lamps, gen]);

  const poolMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        map: falloff,
        color: '#e0a566',
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
        fog: false,
        opacity: 0,
      }),
    [falloff],
  );

  useLayoutEffect(() => {
    const matrix = new THREE.Matrix4();
    lamps.forEach((lamp, i) => {
      matrix.makeRotationY(lamp.rotation).setPosition(lamp.x, lamp.y, lamp.z);
      posts.current?.setMatrixAt(i, matrix);
    });
    if (!posts.current) return;
    posts.current.instanceMatrix.needsUpdate = true;
    posts.current.computeBoundingSphere();
  }, [lamps]);

  useEffect(() => () => pools.dispose(), [pools]);
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
      falloff.dispose();
      poolMaterial.dispose();
    },
    [geometry, material, falloff, poolMaterial],
  );

  useFrame(() => {
    // Lamps switch on at dusk.
    poolMaterial.opacity = Math.max(0, Math.min(1, (scene.glow.value - 0.4) / 0.9)) * 0.5;
    poolMaterial.visible = poolMaterial.opacity > 0.01;
  });

  return (
    <>
      <instancedMesh
        key={lamps.length}
        ref={posts}
        name="street-lamps"
        args={[geometry, material, lamps.length]}
        castShadow
      />
      <mesh geometry={pools} material={poolMaterial} userData={{ helper: true }} />
    </>
  );
}
