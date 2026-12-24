'use client';

import { ChevronRight, Eye, EyeOff } from 'lucide-react';
import { LIGHTING_PRESETS } from '@/config/constants';
import { useGeneratedWorld } from '@/hooks/use-generated-world';
import { cn } from '@/lib/utils';
import { useUIStore, type LayerVisibility } from '@/stores/ui-store';

/** What the scene is made of, how much of each there is, and a switch for each. */
export function LayersPanel() {
  const { world, gen } = useGeneratedWorld();
  const layers = useUIStore((s) => s.layers);
  const { toggleLayer, openPanel } = useUIStore.getState();
  const { stats } = gen;

  const rows: { id: keyof LayerVisibility; label: string; amount: string; section: string }[] = [
    {
      id: 'terrain',
      label: 'Ground',
      amount: gen.geo ? `${gen.size} m square` : world.terrain.style,
      section: 'sec-terrain',
    },
    {
      id: 'water',
      label: 'Water',
      amount: world.water.enabled ? `${(stats.waterCoverage * 100).toFixed(0)}%` : 'Off',
      section: 'sec-terrain',
    },
    {
      id: 'roads',
      label: 'Streets',
      amount: `${(stats.roadLength / 1000).toFixed(1)} km`,
      section: 'sec-roads',
    },
    {
      id: 'buildings',
      label: 'Buildings',
      amount: stats.buildings.toLocaleString(),
      section: 'sec-buildings',
    },
    { id: 'traffic', label: 'Cars and people', amount: '', section: 'sec-display' },
    {
      id: 'vegetation',
      label: 'Trees and grass',
      amount: stats.trees.toLocaleString(),
      section: 'sec-vegetation',
    },
    {
      id: 'effects',
      label: 'Weather',
      amount:
        world.effects.particles === 'none'
          ? LIGHTING_PRESETS[world.lighting.preset].label
          : world.effects.particles,
      section: 'sec-lighting',
    },
  ];

  const edit = (section: string) => {
    openPanel('design');
    // The panel may only just have appeared.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = document.getElementById(section);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        const heading = el?.querySelector<HTMLButtonElement>('h3 button');
        if (heading?.getAttribute('aria-expanded') === 'false') heading.click();
      }),
    );
  };

  return (
    <ul className="py-1">
      {rows.map((row) => {
        const on = layers[row.id];
        return (
          <li key={row.id} className="group flex items-center pr-2 hover:bg-raised">
            <button
              type="button"
              onClick={() => toggleLayer(row.id)}
              aria-pressed={on}
              aria-label={`${on ? 'Hide' : 'Show'} ${row.label.toLowerCase()}`}
              title={on ? 'Hide' : 'Show'}
              className={cn(
                'flex h-9 w-10 shrink-0 items-center justify-center hover:text-ink',
                on ? 'text-ink-muted' : 'text-ink-faint',
              )}
            >
              {on ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
            <button
              type="button"
              onClick={() => edit(row.section)}
              title={`Edit ${row.label.toLowerCase()}`}
              className="flex h-9 min-w-0 flex-1 items-center gap-2 text-left"
            >
              <span className={cn('truncate text-sm', on ? 'text-ink' : 'text-ink-faint')}>
                {row.label}
              </span>
              <span className="ml-auto truncate text-xs tabular-nums text-ink-faint first-letter:uppercase">
                {row.amount}
              </span>
              <ChevronRight
                size={13}
                className="shrink-0 text-ink-faint opacity-0 group-hover:opacity-100"
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
