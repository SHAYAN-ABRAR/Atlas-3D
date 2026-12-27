'use client';

import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { BUILDING_STYLES, MATERIAL_OVERRIDES } from '@/config/constants';
import { settle } from '@/lib/easing';
import { hashString } from '@/lib/utils';
import type { BuildingInstance, FacadeKind, GeneratedWorld, WorldState } from '@/types/world';
import { buildArchitecture } from './architecture';
import { facadeShader } from './facades';
import { GROW_SECONDS, detailMaterial, growing, lamplit, patch, rimLight, scene } from './shaders';
import {
  createFacade,
  createGuards,
  createSurface,
  disposeTextures,
  type PbrTextures,
} from './textures';

/** Longest wait before a building starts to rise. */
const MAX_DELAY = 0.75;

interface Standing {
  h: number;
  delay: number;
  from: number;
}
const lot = (b: BuildingInstance) => `${b.x.toFixed(1)},${b.z.toFixed(1)}`;

const prefersStill = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Buildings({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const style = BUILDING_STYLES[world.city.style];
  const override =
    world.materials.override !== 'none' ? MATERIAL_OVERRIDES[world.materials.override] : null;

  // Seconds since the current set of buildings started to rise.
  const clock = useMemo(() => ({ value: 1e3 }), []);
  const standing = useRef(new Map<string, Standing>());

  const built = useMemo(() => {
    const still = prefersStill();
    const next = new Map<string, Standing>();
    for (const b of gen.buildings) {
      const key = lot(b);
      const before = standing.current.get(key);
      // Continue from whatever height is on screen right now.
      const shown = before
        ? before.h *
          (before.from + (1 - before.from) * settle((clock.value - before.delay) / GROW_SECONDS))
        : 0;
      let from = still ? 1 : shown / b.h;
      if (Math.abs(from - 1) < 0.02) from = 1;
      const ring = Math.hypot(b.x, b.z) / gen.size;
      const delay =
        from === 0 ? Math.min(MAX_DELAY, ring * 0.9 + (hashString(key) % 100) / 500) : 0;
      next.set(key, { h: b.h, delay, from });
    }
    const meshes = buildArchitecture(gen.buildings, {
      styleId: world.city.style,
      style,
      override,
      growth: (b) => next.get(lot(b))!,
    });
    return { ...meshes, next };
  }, [gen, style, world.city.style, override, clock]);

  useLayoutEffect(() => {
    standing.current = built.next;
    clock.value = 0;
  }, [built, clock]);

  useEffect(
    () => () => {
      built.facades.forEach(([, geometry]) => geometry.dispose());
      const { membrane, tiles, details, guards } = built;
      [membrane, tiles, details, guards].forEach((geometry) => geometry?.dispose());
    },
    [built],
  );

  /* ---------------- materials ---------------- */

  const finish = useMemo(() => ({ value: new THREE.Vector2(-1, 0) }), []);
  finish.value.set(override?.roughness ?? -1, override?.metalness ?? 0);

  const library = useMemo(() => {
    const textures = new Map<string, PbrTextures>();
    const materials = new Map<string, THREE.MeshStandardMaterial>();
    const surfaced = (
      key: string,
      make: () => PbrTextures,
      relief: number,
      shade: Parameters<typeof patch>[2],
    ) => {
      let material = materials.get(key);
      if (material) return material;
      const set = make();
      textures.set(key, set);
      material = growing(
        patch(
          new THREE.MeshStandardMaterial({
            vertexColors: true,
            map: set.map,
            normalMap: set.normal,
            normalScale: new THREE.Vector2(relief, relief),
            aoMap: set.orm,
            roughnessMap: set.orm,
            metalnessMap: set.orm,
            roughness: 1,
            metalness: 1,
            ...(set.emissive
              ? {
                  emissiveMap: set.emissive,
                  emissive: new THREE.Color('#ffffff'),
                  emissiveIntensity: 0,
                }
              : {}),
          }),
          set.emissive ? 'facade' : 'roof',
          shade,
        ),
        clock,
      );
      materials.set(key, material);
      return material;
    };
    const roof: typeof lamplit = (shader) => {
      lamplit(shader);
      rimLight(shader, '0.2');
    };
    const railings = createGuards();
    return {
      facade: (kind: FacadeKind) =>
        surfaced(
          kind,
          () => createFacade(kind),
          0.9,
          (shader) => facadeShader(shader, kind, finish),
        ),
      membrane: () => surfaced('membrane', () => createSurface('membrane'), 0.6, roof),
      tiles: () => surfaced('tiles', () => createSurface('tiles'), 1, roof),
      details: growing(detailMaterial(), clock),
      guards: growing(
        patch(
          new THREE.MeshStandardMaterial({
            map: railings,
            vertexColors: true,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            roughness: 0.3,
            metalness: 0.4,
          }),
          'guard',
          lamplit,
        ),
        clock,
      ),
      shadow: growing(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), clock),
      materials,
      dispose() {
        textures.forEach(disposeTextures);
        materials.forEach((m) => m.dispose());
        this.details.dispose();
        this.guards.dispose();
        railings.dispose();
        this.shadow.dispose();
      },
    };
  }, [clock, finish]);
  useEffect(() => () => library.dispose(), [library]);

  useFrame((_, delta) => {
    clock.value += Math.min(delta, 0.05);
    // Only exported models use this; on screen the facade shader lights the rooms.
    library.materials.forEach((m) => {
      if (m.emissiveMap) m.emissiveIntensity = scene.glow.value;
    });
  });
  library.materials.forEach((m) => {
    if (m.emissiveMap) m.emissive.set(style.windowColor).lerp(new THREE.Color('#ffffff'), 0.72);
  });

  if (!gen.buildings.length) return null;

  return (
    <group name="buildings">
      {built.facades.map(([kind, geometry]) => (
        <mesh
          key={kind}
          name={`facades-${kind}`}
          geometry={geometry}
          material={library.facade(kind)}
          customDepthMaterial={library.shadow}
          castShadow
          receiveShadow
        />
      ))}
      {built.membrane && (
        <mesh
          name="roofs"
          geometry={built.membrane}
          material={library.membrane()}
          customDepthMaterial={library.shadow}
          castShadow
          receiveShadow
        />
      )}
      {built.tiles && (
        <mesh
          name="pitched-roofs"
          geometry={built.tiles}
          material={library.tiles()}
          customDepthMaterial={library.shadow}
          castShadow
          receiveShadow
        />
      )}
      {built.details && (
        <mesh
          name="architectural-details"
          geometry={built.details}
          material={library.details}
          customDepthMaterial={library.shadow}
          castShadow
          receiveShadow
        />
      )}
      {built.guards && (
        <mesh name="railings" geometry={built.guards} material={library.guards} receiveShadow />
      )}
    </group>
  );
}
