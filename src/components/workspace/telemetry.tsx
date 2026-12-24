'use client';

import { ChevronUp } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { QUALITY_LEVELS } from '@/config/constants';
import { useGeneratedWorld } from '@/hooks/use-generated-world';
import { viewportRuntime } from '@/lib/bus';
import { formatLatLon, worldToLatLon } from '@/lib/geo';
import { cn, modKey } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { bearing } from './viewport-controls';

const WINDS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Where the data on screen comes from. Its licences ask for this to stay visible. */
export function Credits({
  gen,
  world,
  className,
}: {
  gen: GeneratedWorld;
  world: WorldState;
  className?: string;
}) {
  if (!gen.geo) return null;
  const source = world.map.analysis?.elevation?.source;
  const link = 'underline decoration-transparent underline-offset-2 hover:decoration-current';
  return (
    <span className={cn('truncate text-2xs', className)}>
      <a
        className={link}
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
      >
        © OpenStreetMap contributors
      </a>
      {source === 'terrain-tiles' && (
        <>
          {', '}
          <a
            className={link}
            href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md"
            target="_blank"
            rel="noreferrer"
          >
            Mapzen terrain
          </a>
        </>
      )}
      {source === 'open-meteo' && (
        <>
          {', '}
          <a className={link} href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Copernicus DEM by Open-Meteo
          </a>
        </>
      )}
    </span>
  );
}

function Reading({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn('shrink-0 whitespace-nowrap', className)}>
      <span className="mr-1.5 text-ink-faint">{label}</span>
      <span className="font-mono tabular-nums text-ink">{children}</span>
    </span>
  );
}

/** Live readings under the scene: where the pointer is, where the camera looks, how fast it draws. */
export function TelemetryBar() {
  const { world, gen } = useGeneratedWorld();
  const quality = useUIStore((s) => s.quality);
  const bottomOpen = useUIStore((s) => s.bottomOpen);
  const { togglePanel } = useUIStore.getState();
  const problem = useProjectStore((s) => s.logs[s.logs.length - 1]?.level === 'error');
  const [, tick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => tick((t) => t + 1), 140);
    return () => clearInterval(id);
  }, []);

  const { cursor, cameraTarget, cameraPosition, cameraHeading, fps } = viewportRuntime;
  const [x, y, z] = cursor ?? cameraTarget ?? cameraPosition;
  const { geo } = gen;
  // Real ground is drawn stretched when exaggerated; the reading stays true.
  const height = geo ? gen.heightAt(x, z) / (world.map.exaggeration ?? 1) + gen.seaLevelOffset : y;
  const facing = bearing(cameraHeading);
  const ll = geo && worldToLatLon(geo, x, z);

  return (
    <footer className="flex h-7 shrink-0 select-none items-center gap-5 overflow-hidden border-t border-line bg-surface pl-3 text-2xs">
      <Reading label={cursor ? 'Pointer' : 'Centre'}>
        {ll
          ? formatLatLon(ll.lat, ll.lon)
          : `${Math.abs(x).toFixed(0)} m ${x < 0 ? 'W' : 'E'}, ${Math.abs(z).toFixed(0)} m ${z < 0 ? 'N' : 'S'}`}
      </Reading>
      <Reading label="Height">{height.toFixed(1)} m</Reading>
      <Reading label="Facing">
        {String(Math.round(facing) % 360).padStart(3, '0')}° {WINDS[Math.round(facing / 45) % 8]}
      </Reading>
      <Credits gen={gen} world={world} className="ml-auto min-w-0 text-ink-faint" />
      <span className={cn('flex shrink-0 items-center gap-5', !geo && 'ml-auto')}>
        <Reading label={QUALITY_LEVELS[quality].label}>
          <span className={cn(fps < 28 && 'text-warn')}>{fps.toFixed(0).padStart(2)} fps</span>
        </Reading>
        <button
          type="button"
          onClick={() => togglePanel('bottom')}
          aria-expanded={bottomOpen}
          title={`Activity (${modKey} J)`}
          className="flex h-7 items-center gap-1.5 border-l border-line px-3 text-ink-muted hover:bg-raised hover:text-ink"
        >
          {problem && !bottomOpen && (
            <span className="h-1.5 w-1.5 bg-danger" aria-label="Something went wrong" />
          )}
          Activity
          <ChevronUp
            size={12}
            className={cn(
              'transition-transform duration-200 ease-swift',
              bottomOpen && 'rotate-180',
            )}
          />
        </button>
      </span>
    </footer>
  );
}
