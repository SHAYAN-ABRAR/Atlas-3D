'use client';

import { useDeferredValue, useMemo } from 'react';
import { generateWorld } from '@/lib/worldgen';
import { useProjectStore } from '@/stores/project-store';

/**
 * The current world and what it generates to. Deferred, so a slider keeps
 * following the pointer while the scene catches up a moment later.
 */
export function useGeneratedWorld() {
  const world = useDeferredValue(useProjectStore((s) => s.world));
  const gen = useMemo(() => generateWorld(world), [world]);
  return { world, gen };
}
