'use client';

import { useEffect, useLayoutEffect, useMemo, type Ref } from 'react';
import type * as THREE from 'three';
import type { LayerVisibility } from '@/stores/ui-store';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { Atmosphere } from './atmosphere';
import { Buildings } from './buildings';
import { Grass } from './grass';
import { createGroundMap } from './ground-map';
import { Particles } from './particles';
import { Roads } from './roads';
import { share } from './shaders';
import { Terrain } from './terrain';
import { StreetLife } from './traffic';
import { Vegetation } from './vegetation';
import { Water } from './water';

/** A generated world with its light, weather and street life, ready to put in any canvas. */
export function WorldScene({
  world,
  gen,
  layers,
  exportRef,
}: {
  world: WorldState;
  gen: GeneratedWorld;
  layers: LayerVisibility;
  /** The part of the scene that model exports contain. */
  exportRef?: Ref<THREE.Group>;
}) {
  const groundMap = useMemo(
    () => createGroundMap(gen, world, layers.buildings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gen, world.roads.sidewalks, layers.buildings],
  );
  useEffect(() => () => groundMap.dispose(), [groundMap]);
  useLayoutEffect(() => share('plan', groundMap, gen.size), [groundMap, gen.size]);

  return (
    <>
      <Atmosphere gen={gen} world={world} />
      <group ref={exportRef} name="atlas-world">
        {layers.terrain && <Terrain gen={gen} world={world} />}
        {layers.water && world.water.enabled && <Water gen={gen} world={world} />}
        {layers.roads && <Roads gen={gen} world={world} />}
        {layers.buildings && <Buildings gen={gen} world={world} />}
        {layers.vegetation && <Vegetation gen={gen} world={world} />}
      </group>
      {layers.vegetation && layers.terrain && world.vegetation.enabled && (
        <Grass gen={gen} world={world} groundMap={groundMap} />
      )}
      {layers.traffic && layers.roads && <StreetLife gen={gen} world={world} />}
      {layers.effects && <Particles mode={world.effects.particles} gen={gen} />}
    </>
  );
}
