'use client';

import { useEffect, useState } from 'react';
import { DEFAULT_WORLD } from '@/config/constants';
import { WORLD_TEMPLATES } from '@/config/world-templates';
import { renderThumbnail } from '@/lib/minimap-draw';
import { buildWorld } from '@/lib/worldgen';
import { applyCommands } from '@/services/commands';
import type { WorldState } from '@/types/world';

/** Maps of the starter worlds, drawn once by the same generator that builds them. */
const maps = new Map<string, string>();

function useTemplateMaps() {
  const [, redraw] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    // One at a time, so the panel opens at once and the scene keeps moving.
    const next = () => {
      const template = WORLD_TEMPLATES.find((t) => !maps.has(t.id));
      if (!template) return;
      const patch = template.patch(DEFAULT_WORLD);
      const world = { ...DEFAULT_WORLD, ...patch, seed: 4177 } as WorldState;
      maps.set(template.id, renderThumbnail(buildWorld(world), world, 176));
      redraw((n) => n + 1);
      timer = setTimeout(next, 60);
    };
    timer = setTimeout(next, 120);
    return () => clearTimeout(timer);
  }, []);
  return maps;
}

export function WorldsPanel() {
  const thumbnails = useTemplateMaps();
  return (
    <div className="pb-2">
      <p className="px-4 pb-2 pt-1 text-xs text-ink-muted">
        Invented places to start from. Each click makes a new variation.
      </p>
      <ul>
        {WORLD_TEMPLATES.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => applyCommands([{ action: 'generate_world', template: t.id }])}
              className="flex w-full gap-3 px-4 py-2 text-left hover:bg-raised"
            >
              <span className="mt-0.5 h-[55px] w-[88px] shrink-0 overflow-hidden rounded border border-line-strong bg-raised">
                {thumbnails.has(t.id) && (
                  <img src={thumbnails.get(t.id)} alt="" className="h-full w-full object-cover" />
                )}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-ink">{t.name}</span>
                <span className="mt-0.5 block text-xs text-ink-muted">{t.description}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
