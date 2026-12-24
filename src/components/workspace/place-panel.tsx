'use client';

import { ImageUp, MapPin } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useDropzone } from 'react-dropzone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useGeneratedWorld } from '@/hooks/use-generated-world';
import { formatLatLon } from '@/lib/geo';
import { cn } from '@/lib/utils';
import { importFile, reanalyzeMap } from '@/services/map-import';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import type { GeoReference } from '@/types/world';

const FOUND_BY: Record<GeoReference['method'], string> = {
  search: 'Picked on the map',
  coordinates: 'Coordinates in the map',
  labels: 'Place names printed on the map',
  photo: 'GPS position in the photo',
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt className="shrink-0 text-xs text-ink-faint">{label}</dt>
      <dd className="min-w-0 text-right text-xs text-ink">{children}</dd>
    </div>
  );
}

const degrees = (from: number, to: number) => `${from.toFixed(5)} to ${to.toFixed(5)}`;

/** The real place this world is built from. */
function CurrentPlace({ geo }: { geo: GeoReference }) {
  const { gen, world } = useGeneratedWorld();
  const analysis = useProjectStore((s) => s.world.map.analysis)!;
  const { updateWorld } = useProjectStore.getState();
  const open = useUIStore.getState().set;
  const footprints = analysis.footprints ?? [];
  const measured = footprints.filter((f) => f.h !== undefined).length;
  const elevation = analysis.elevation;
  // A plain loop: spreading tens of thousands of values into Math.min overflows the stack.
  let [low, high] = [Infinity, -Infinity];
  for (const v of elevation?.values ?? []) {
    low = Math.min(low, v);
    high = Math.max(high, v);
  }

  return (
    <section className="px-4 pb-4 pt-1">
      <h3 className="text-base font-semibold leading-5 text-ink">{analysis.location}</h3>
      {geo.address && <p className="mt-1 text-xs text-ink-muted">{geo.address}</p>}
      <dl className="mt-3 border-y border-line py-1.5">
        <Fact label="Centre">
          <span className="font-mono text-2xs tabular-nums">
            {formatLatLon(geo.lat, geo.lon, 4)}
          </span>
        </Fact>
        <Fact label="Latitudes">
          <span className="font-mono text-2xs tabular-nums">
            {degrees(geo.bbox[0], geo.bbox[2])}
          </span>
        </Fact>
        <Fact label="Longitudes">
          <span className="font-mono text-2xs tabular-nums">
            {degrees(geo.bbox[1], geo.bbox[3])}
          </span>
        </Fact>
        <Fact label="Area">
          {geo.sideMeters.toLocaleString()} × {geo.sideMeters.toLocaleString()} m
        </Fact>
        <Fact label="Found by">{FOUND_BY[geo.method]}</Fact>
        <Fact label="Buildings">
          {footprints.length.toLocaleString()} mapped, {measured.toLocaleString()} with a height
        </Fact>
        <Fact label="Ground">
          {elevation
            ? `${low.toFixed(0)} to ${high.toFixed(0)} m above sea level`
            : 'No elevation data, drawn flat'}
        </Fact>
      </dl>
      <Switch
        className="mt-3"
        label="Build from this place"
        checked={world.map.enabled}
        onChange={(v) =>
          updateWorld(
            { map: { enabled: v } },
            v ? `Show ${analysis.location}` : `Hide ${analysis.location}`,
          )
        }
      />
      {!gen.geo && (
        <p className="mt-2 text-xs text-ink-faint">
          Switched off, so the world is invented from its seed.
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          className="flex-1"
          onClick={() => open({ placeOpen: true, placeQuery: '' })}
        >
          Move or resize
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() =>
            updateWorld({ map: { enabled: false, analysis: null } }, `Remove ${analysis.location}`)
          }
        >
          Remove
        </Button>
      </div>
    </section>
  );
}

function FindPlace() {
  const [query, setQuery] = useState('');
  const { set } = useUIStore.getState();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    set({ placeOpen: true, placeQuery: query.trim() });
  };
  return (
    <section className="px-4 pb-4 pt-1">
      <p className="text-sm text-ink-muted">
        Build a real neighbourhood to scale, with its own streets, buildings and hills.
      </p>
      <form onSubmit={submit} className="mt-3 flex gap-2" role="search">
        <Input
          type="search"
          aria-label="Place, address or coordinates"
          placeholder="Place or coordinates"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button type="submit" variant="primary">
          Find
        </Button>
      </form>
      <button
        type="button"
        onClick={() => set({ placeOpen: true, placeQuery: '' })}
        className="mt-2 inline-flex items-center gap-1.5 rounded text-xs text-ink-muted underline decoration-line-strong underline-offset-4 hover:text-ink"
      >
        <MapPin size={12} />
        Choose on a map
      </button>
    </section>
  );
}

function SourceImage() {
  const mapImage = useProjectStore((s) => s.mapImage);
  const map = useProjectStore((s) => s.world.map);
  const busy = useUIStore((s) => !!s.task);
  const { setMapImage, updateWorld } = useProjectStore.getState();
  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    accept: { 'image/*': [], 'application/json': ['.atlas3d'] },
    multiple: false,
    noClick: true,
    noKeyboard: true,
    onDrop: (accepted, rejected) => {
      const file = accepted[0] ?? rejected[0]?.file;
      if (file) void importFile(file);
    },
  });

  return (
    <section {...getRootProps({ className: 'border-t border-line px-4 py-4' })}>
      <input {...getInputProps({ 'aria-label': 'Map image' })} />
      <h3 className="text-sm font-semibold text-ink">Map image</h3>
      {mapImage ? (
        <>
          <img
            src={mapImage}
            alt="The map this world was read from"
            className="mt-2 max-h-44 w-full rounded border border-line-strong object-cover"
          />
          {map.analysis && !map.analysis.geo && (
            <Switch
              className="mt-3"
              label="Follow this map"
              checked={map.enabled}
              onChange={(v) =>
                updateWorld({ map: { enabled: v } }, v ? 'Follow the map' : 'Ignore the map')
              }
            />
          )}
          <div className="mt-3 flex gap-2">
            <Button
              size="sm"
              className="flex-1"
              disabled={busy}
              onClick={() => void reanalyzeMap()}
            >
              Read again
            </Button>
            <Button size="sm" disabled={busy} onClick={open}>
              Replace
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setMapImage(null);
                // A located place no longer needs the picture it came from.
                if (!map.analysis?.geo)
                  updateWorld({ map: { enabled: false, analysis: null } }, 'Remove map image');
              }}
            >
              Remove
            </Button>
          </div>
        </>
      ) : (
        <button
          type="button"
          onClick={open}
          disabled={busy}
          className={cn(
            'mt-2 flex w-full items-start gap-3 rounded border border-dashed p-3 text-left transition-colors disabled:opacity-50',
            isDragActive
              ? 'border-accent-ink bg-overlay'
              : 'border-line-strong hover:border-ink-faint hover:bg-raised',
          )}
        >
          <ImageUp size={16} className="mt-0.5 shrink-0 text-ink-muted" />
          <span>
            <span className="block text-sm text-ink">
              {isDragActive ? 'Drop to read it' : 'Add a map image'}
            </span>
            <span className="mt-0.5 block text-xs text-ink-muted">
              Printed place names put it on the globe. Sketches and plans are read by color.
            </span>
          </span>
        </button>
      )}
    </section>
  );
}

export function PlacePanel() {
  const geo = useProjectStore((s) => s.world.map.analysis?.geo);
  return (
    <>
      {geo ? <CurrentPlace geo={geo} /> : <FindPlace />}
      <SourceImage />
    </>
  );
}
