'use client';

import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { QUALITY_LEVELS, VEGETATION_STYLES } from '@/config/constants';
import { selectDetailInstances } from '@/lib/render-quality';
import { surroundingTrees } from '@/lib/worldgen/vegetation';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld, TreeInstance, VegetationStyle, WorldState } from '@/types/world';
import { growSpecies, leafMaterial, swaying, type TreeModel } from './foliage';
import {
  createBark,
  createLeaves,
  disposeTextures,
  type BarkKind,
  type LeafKind,
  type PbrTextures,
} from './textures';

/** One tree shape, its instances sorted into detail levels as the camera moves. */
interface Stand {
  model: TreeModel;
  trees: TreeInstance[];
  matrices: Float32Array;
  colors: Float32Array;
  level: Uint8Array;
  wood: THREE.InstancedMesh[];
  leaves: THREE.InstancedMesh[];
}

/** Models, bark and leaves for a planting style, shared by every tree in the scene. */
function useTreeAssets(style: VegetationStyle) {
  const assets = useMemo(() => {
    const species = growSpecies(style);
    const models = species.flat();
    const barks = new Map<BarkKind, PbrTextures>();
    const sprays = new Map<LeafKind, THREE.DataTexture>();
    const materials = new Map<TreeModel, { wood: THREE.Material; leaves: THREE.Material }>();
    const depth = (map: THREE.Texture | null) =>
      swaying(
        new THREE.MeshDepthMaterial({
          depthPacking: THREE.RGBADepthPacking,
          map,
          alphaTest: map ? 0.42 : 0,
        }),
      );
    // Crowns cast the shadow of their leaves, not of the cards they are drawn on.
    const shadows = { wood: depth(null), leaves: new Map<LeafKind, THREE.Material>() };
    for (const m of models) {
      if (!barks.has(m.bark)) barks.set(m.bark, createBark(m.bark));
      if (!sprays.has(m.leaf)) {
        sprays.set(m.leaf, createLeaves(m.leaf));
        shadows.leaves.set(m.leaf, depth(sprays.get(m.leaf)!));
      }
      const bark = barks.get(m.bark)!;
      materials.set(m, {
        wood: swaying(
          new THREE.MeshStandardMaterial({
            color: m.barkColor,
            map: bark.map,
            normalMap: bark.normal,
            aoMap: bark.orm,
            roughness: 0.95,
          }),
        ),
        leaves: leafMaterial(sprays.get(m.leaf)!),
      });
    }
    return {
      species,
      materials,
      shadows,
      dispose() {
        models.forEach((m) =>
          m.levels.forEach((l) => [l.wood, l.leaves].forEach((g) => g.dispose())),
        );
        materials.forEach((m) => [m.wood, m.leaves].forEach((x) => x.dispose()));
        barks.forEach(disposeTextures);
        sprays.forEach((t) => t.dispose());
        shadows.wood.dispose();
        shadows.leaves.forEach((m) => m.dispose());
      },
    };
  }, [style]);
  useEffect(() => () => assets.dispose(), [assets]);
  return assets;
}

/** Instanced trees, resorted into detail levels whenever the camera has moved. */
function useStands(
  trees: TreeInstance[],
  assets: ReturnType<typeof useTreeAssets>,
  style: VegetationStyle,
): Stand[] {
  const ranges = QUALITY_LEVELS[useUIStore((s) => s.quality)].leaves;
  const stands = useMemo(() => {
    const palette = VEGETATION_STYLES[style].canopy;
    const groups = new Map<TreeModel, TreeInstance[]>();
    for (const t of trees) {
      const options = assets.species[t.kind];
      const model = options[Math.floor(t.tint * 997) % options.length];
      const group = groups.get(model);
      if (group) group.push(t);
      else groups.set(model, [t]);
    }
    const matrix = new THREE.Matrix4();
    const at = new THREE.Vector3();
    const turn = new THREE.Quaternion();
    const size = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();
    const needles = new THREE.Color(0.68, 0.8, 0.86);
    const leaves = new THREE.Color(0.86, 0.84, 0.88);
    return Array.from(groups, ([model, members]): Stand => {
      const n = members.length;
      const matrices = new Float32Array(n * 16);
      const colors = new Float32Array(n * 3);
      members.forEach((t, i) => {
        const spin = (t.tint * 7919) % 1;
        turn.setFromAxisAngle(up, spin * Math.PI * 2);
        size.set(1, 0.9 + ((t.tint * 1361) % 1) * 0.24, 1).multiplyScalar(t.scale * 0.92);
        matrix.compose(at.set(t.x, t.y, t.z), turn, size).toArray(matrices, i * 16);
        color.set(palette[Math.floor(t.tint * palette.length) % palette.length]);
        color.offsetHSL((spin - 0.5) * 0.045, (spin - 0.5) * 0.08, 0);
        // Needles hold less light than broad leaves and lean toward blue.
        color.multiply(model.leaf === 'needle' ? needles : leaves);
        color.multiplyScalar(0.94 + ((t.tint * 53) % 1) * 0.36).toArray(colors, i * 3);
      });
      const materials = assets.materials.get(model)!;
      const meshes = model.levels.map((level, l) => {
        const trunk = new THREE.InstancedMesh(level.wood, materials.wood, n);
        const crown = new THREE.InstancedMesh(level.leaves, materials.leaves, n);
        // Trunk and crown stand in the same place, so they share one buffer.
        crown.instanceMatrix = trunk.instanceMatrix;
        crown.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
        for (const mesh of [trunk, crown]) {
          mesh.count = 0;
          mesh.frustumCulled = false;
          mesh.castShadow = l < 2;
          mesh.receiveShadow = true;
          mesh.customDepthMaterial =
            mesh === trunk ? assets.shadows.wood : assets.shadows.leaves.get(model.leaf)!;
          mesh.name = `${model.species}-${mesh === trunk ? 'wood' : 'leaves'}-${l}`;
        }
        return { trunk, crown };
      });
      return {
        model,
        trees: members,
        matrices,
        colors,
        level: new Uint8Array(n).fill(255),
        wood: meshes.map((m) => m.trunk),
        leaves: meshes.map((m) => m.crown),
      };
    });
  }, [trees, assets, style]);

  useEffect(
    () => () => stands.forEach((s) => [...s.wood, ...s.leaves].forEach((mesh) => mesh.dispose())),
    [stands],
  );

  const sorted = useRef<{
    at: THREE.Vector3;
    stands: Stand[] | null;
    ranges: readonly number[] | null;
  }>({
    at: new THREE.Vector3(Infinity, 0, 0),
    stands: null,
    ranges: null,
  });
  useFrame(({ camera }) => {
    const last = sorted.current;
    const p = camera.position;
    if (last.stands === stands && last.ranges === ranges && last.at.distanceTo(p) < 4) return;
    sorted.current = { at: p.clone(), stands, ranges };
    for (const stand of stands) {
      const counts = [0, 0, 0];
      stand.trees.forEach((t, i) => {
        const d = Math.hypot(t.x - p.x, t.y + 4 - p.y, t.z - p.z);
        // Whoever is already detailed stays so a little longer, so trees on the
        // boundary do not flicker between two shapes.
        const now = stand.level[i];
        const near = ranges[0] * (now === 0 ? 1.1 : 1);
        const mid = ranges[1] * (now <= 1 ? 1.08 : 1);
        const level = d < near ? 0 : d < mid ? 1 : 2;
        stand.level[i] = level;
        const k = counts[level]++;
        (stand.wood[level].instanceMatrix.array as Float32Array).set(
          stand.matrices.subarray(i * 16, i * 16 + 16),
          k * 16,
        );
        (stand.leaves[level].instanceColor!.array as Float32Array).set(
          stand.colors.subarray(i * 3, i * 3 + 3),
          k * 3,
        );
      });
      counts.forEach((count, level) => {
        stand.wood[level].count = stand.leaves[level].count = count;
        stand.wood[level].instanceMatrix.needsUpdate = true;
        stand.leaves[level].instanceColor!.needsUpdate = true;
      });
    }
  });

  return stands;
}

const meshesOf = (stands: Stand[]) =>
  stands.flatMap((s) =>
    [...s.wood, ...s.leaves].map((mesh) => <primitive key={mesh.uuid} object={mesh} />),
  );

export function Vegetation({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const { style, enabled, density } = world.vegetation;
  const fraction = QUALITY_LEVELS[useUIStore((s) => s.quality)].vegetationScale;
  const trees = useMemo(() => selectDetailInstances(gen.trees, fraction), [gen, fraction]);
  const scenery = useMemo(
    () => selectDetailInstances(surroundingTrees(gen, world), fraction),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gen, fraction, style, enabled, density, world.seed],
  );
  const assets = useTreeAssets(style);
  const stands = useStands(trees, assets, style);
  const woods = useStands(scenery, assets, style);
  return (
    <>
      <group name="vegetation">{meshesOf(stands)}</group>
      <group name="surrounding-woods" userData={{ helper: true }}>
        {meshesOf(woods)}
      </group>
    </>
  );
}
