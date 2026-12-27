'use client';

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { UNPAVED_STYLES } from '@/lib/worldgen/city';
import { drivesOnLeft } from '@/lib/geo';
import type { BuildingStyle, GeneratedWorld, WorldState } from '@/types/world';
import { MeshBuilder, rgb } from './mesh-builder';
import { buildRoadMeshes, type Lamp } from './road-geometry';
import { detailMaterial, pavementShader, share, streetShader } from './shaders';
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
  const blocks = useMemo(() => createSurface('masonry'), []);
  const structure = useMemo(() => detailMaterial(), []);
  const wet = world.lighting.preset === 'rain' || world.effects.particles === 'rain';

  useEffect(
    () => () => {
      const { pavement, walks, masonry, paint, structure } = meshes;
      [pavement, walks, masonry, paint, structure].forEach((g) => g?.dispose());
    },
    [meshes],
  );
  useEffect(() => () => disposeTextures(ground), [ground]);
  useEffect(() => () => disposeTextures(pavers), [pavers]);
  useEffect(() => () => disposeTextures(blocks), [blocks]);
  useEffect(() => () => structure.dispose(), [structure]);

  if (!meshes.pavement && !meshes.walks) return null;

  return (
    <group name="roads">
      {meshes.pavement && (
        <mesh name="pavement" geometry={meshes.pavement} receiveShadow>
          <meshStandardMaterial
            key={paved ? 'asphalt' : 'dirt'}
            color={PAVEMENT[world.city.style]}
            map={ground.map}
            normalMap={ground.normal}
            normalScale={RELIEF}
            aoMap={ground.orm}
            roughnessMap={ground.orm}
            roughness={wet ? (paved ? 0.42 : 0.8) : 1}
            metalness={0.02}
            onBeforeCompile={pavementShader}
            customProgramCacheKey={() => 'atlas-pavement'}
          />
        </mesh>
      )}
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
            onBeforeCompile={streetShader}
            customProgramCacheKey={() => 'atlas-street'}
          />
        </mesh>
      )}
      {meshes.masonry && (
        <mesh name="walls" geometry={meshes.masonry} castShadow receiveShadow>
          <meshStandardMaterial
            vertexColors
            map={blocks.map}
            normalMap={blocks.normal}
            aoMap={blocks.orm}
            roughnessMap={blocks.orm}
            roughness={wet ? 0.7 : 1}
            metalness={0}
            onBeforeCompile={streetShader}
            customProgramCacheKey={() => 'atlas-street'}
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
            onBeforeCompile={streetShader}
            customProgramCacheKey={() => 'atlas-street'}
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
      {meshes.lamps.length > 0 && <StreetLamps lamps={meshes.lamps} size={gen.size} />}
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

/** Lamp heads hang this high, and this far out from their post. */
const LAMP_HEIGHT = 7;
const LAMP_ARM = 1.75;
/** Beyond this the light of a single lamp no longer counts. */
const LAMP_REACH = 26;

/**
 * Every street lamp of the district as one picture from above: how much light
 * reaches the ground in red (as a square root, which keeps the dim ends
 * smooth), and the lamp heads in green, for wet streets to mirror.
 */
function createLampMap(lamps: Lamp[], size: number): THREE.DataTexture {
  const px = size > 700 ? 2048 : 1024;
  const k = px / size;
  const light = new Float32Array(px * px);
  const heads = new Float32Array(px * px);
  const spread = Math.ceil(LAMP_REACH * k);
  const edge = (1 + (LAMP_REACH / LAMP_HEIGHT) ** 2) ** -1.5;
  // Every lamp shines the same, so one quarter of its light is worked out once.
  const n = spread + 1;
  const [pool, head] = [new Float32Array(n * n), new Float32Array(n * n)];
  for (let i = 0; i < n * n; i++) {
    const d2 = ((i % n) ** 2 + Math.floor(i / n) ** 2) / (k * k);
    pool[i] = Math.max(0, (1 + d2 / LAMP_HEIGHT ** 2) ** -1.5 - edge);
    head[i] = Math.exp(-d2 * 2.2);
  }
  for (const lamp of lamps) {
    const cx = Math.round((lamp.x + Math.sin(lamp.rotation) * LAMP_ARM + size / 2) * k - 0.5);
    const cz = Math.round((lamp.z + Math.cos(lamp.rotation) * LAMP_ARM + size / 2) * k - 0.5);
    for (let y = Math.max(0, cz - spread); y <= Math.min(px - 1, cz + spread); y++)
      for (let x = Math.max(0, cx - spread); x <= Math.min(px - 1, cx + spread); x++) {
        const i = Math.abs(y - cz) * n + Math.abs(x - cx);
        light[y * px + x] += pool[i];
        heads[y * px + x] += head[i];
      }
  }
  const data = new Uint8Array(px * px * 2);
  for (let i = 0; i < light.length; i++) {
    data[i * 2] = Math.round(255 * Math.sqrt(Math.min(1, light[i] / 2)));
    data[i * 2 + 1] = Math.round(255 * Math.min(1, heads[i]));
  }
  const texture = new THREE.DataTexture(data, px, px, THREE.RGFormat);
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

function StreetLamps({ lamps, size }: { lamps: Lamp[]; size: number }) {
  const posts = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(lampGeometry, []);
  const material = useMemo(() => detailMaterial(), []);
  const map = useMemo(() => createLampMap(lamps, size), [lamps, size]);
  useLayoutEffect(() => share('lamps', map, size), [map, size]);
  useEffect(() => () => map.dispose(), [map]);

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

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  return (
    <instancedMesh
      key={lamps.length}
      ref={posts}
      name="street-lamps"
      args={[geometry, material, lamps.length]}
      castShadow
    />
  );
}
