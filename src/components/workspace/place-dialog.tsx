'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SliderField } from '@/components/ui/slider';
import {
  DEFAULT_AREA_METERS,
  MAX_AREA_METERS,
  MIN_AREA_METERS,
  formatLatLon,
  haversineMeters,
  parseCoordinates,
  type LatLon,
} from '@/lib/geo';
import { cn } from '@/lib/utils';
import { describePoint, geocoderEnabled, searchPlaces, type Place } from '@/services/geocode';
import { buildRealPlace } from '@/services/map-import';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import { PlaceMap } from './place-map';

export function PlaceDialog() {
  const open = useUIStore((s) => s.placeOpen);
  const close = useCallback(
    () => useUIStore.getState().set({ placeOpen: false, placeQuery: '' }),
    [],
  );
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Build a real place"
      className="h-[92dvh] sm:h-[640px] sm:max-w-[940px]"
    >
      <PlacePicker onDone={close} />
    </Dialog>
  );
}

type Search =
  | { state: 'idle' }
  | { state: 'busy' }
  | { state: 'done'; places: Place[] }
  | { state: 'failed'; message: string };

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function PlacePicker({ onDone }: { onDone: () => void }) {
  const initialQuery = useUIStore.getState().placeQuery;
  const current = useProjectStore.getState().world.map.analysis;
  const [query, setQuery] = useState(initialQuery);
  const [search, setSearch] = useState<Search>({ state: 'idle' });
  const [picked, setPicked] = useState<Place | null>(null);
  const [center, setCenter] = useState<LatLon | null>(
    !initialQuery && current?.geo ? { lat: current.geo.lat, lon: current.geo.lon } : null,
  );
  const [side, setSide] = useState(
    !initialQuery && current?.geo ? current.geo.sideMeters : DEFAULT_AREA_METERS,
  );
  const [build, setBuild] = useState<{ status?: string; error?: string }>({});
  const searching = useRef<AbortController | null>(null);
  const building = useRef<AbortController | null>(null);

  // Closing the dialog stops whatever it was waiting for.
  useEffect(
    () => () => {
      searching.current?.abort();
      building.current?.abort();
    },
    [],
  );

  const choose = (place: Place) => {
    setPicked(place);
    setCenter({ lat: place.lat, lon: place.lon });
    setSide(place.sideMeters);
    setBuild({});
  };

  const run = useCallback(async (text: string) => {
    searching.current?.abort();
    if (!text) return;
    const point = parseCoordinates(text);
    if (point) {
      setSearch({ state: 'idle' });
      setPicked(null);
      setCenter(point);
      setBuild({});
      return;
    }
    const controller = new AbortController();
    searching.current = controller;
    setSearch({ state: 'busy' });
    try {
      const places = await searchPlaces(text, controller.signal);
      if (controller.signal.aborted) return;
      setSearch({ state: 'done', places });
      if (places[0]) choose(places[0]);
    } catch (err) {
      if (!controller.signal.aborted) setSearch({ state: 'failed', message: messageOf(err) });
    }
  }, []);

  useEffect(() => {
    if (initialQuery) void run(initialQuery);
    // Once, with whatever the dialog was opened for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(query.trim());
  };

  const start = async () => {
    if (!center) return;
    building.current?.abort();
    const controller = new AbortController();
    building.current = controller;
    const { signal } = controller;
    const status = (text: string) => !signal.aborted && setBuild({ status: text });
    status('Looking up the address…');
    try {
      // The result still describes the spot unless the map was moved well away from it.
      const near = picked && haversineMeters(picked, center) < 150 ? picked : null;
      const place = near ?? (await describePoint(center, signal));
      await buildRealPlace(
        {
          ...center,
          sideMeters: side,
          name: place?.name || formatLatLon(center.lat, center.lon, 4),
          address: place?.detail,
          countryCode: place?.countryCode,
          method: 'search',
        },
        status,
        signal,
      );
      if (!signal.aborted) onDone();
    } catch (err) {
      if (!signal.aborted) setBuild({ error: messageOf(err) });
    }
  };
  const stop = () => {
    building.current?.abort();
    setBuild({});
  };

  const busy = build.status !== undefined;
  const places = search.state === 'done' ? search.places : [];

  return (
    <div className="flex h-full flex-col sm:flex-row">
      <div className="flex shrink-0 flex-col sm:w-[300px] sm:border-r sm:border-line">
        <form onSubmit={submit} role="search" className="flex gap-2 p-4 pb-3">
          <Input
            data-autofocus
            type="search"
            aria-label="Place, address, coordinates or map link"
            placeholder={
              geocoderEnabled ? 'Place, address or coordinates' : 'Coordinates or map link'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button type="submit" disabled={!query.trim() || search.state === 'busy'}>
            {search.state === 'busy' ? 'Searching' : 'Search'}
          </Button>
        </form>

        <div
          className="max-h-36 min-h-0 overflow-y-auto sm:max-h-none sm:flex-1"
          aria-live="polite"
        >
          {search.state === 'busy' && <div className="atlas-progress mx-4" />}
          {search.state === 'failed' && (
            <p className="px-4 py-2 text-sm text-danger">{search.message}</p>
          )}
          {search.state === 'done' && !places.length && (
            <p className="px-4 py-2 text-sm text-ink-muted">
              Nothing found for “{query.trim()}”. Check the spelling, add the city or country, or
              paste coordinates.
            </p>
          )}
          {search.state === 'idle' && !center && (
            <p className="hidden px-4 py-2 text-sm text-ink-muted sm:block">
              Search and press Enter, or paste coordinates or a link from any map site. Then drag
              the map to frame the ground you want.
            </p>
          )}
          <ul>
            {places.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  aria-pressed={picked?.id === p.id}
                  onClick={() => choose(p)}
                  className={cn(
                    'relative w-full px-4 py-2 text-left',
                    picked?.id === p.id
                      ? 'bg-overlay before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent'
                      : 'hover:bg-raised',
                  )}
                >
                  <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                  <span className="mt-0.5 line-clamp-2 text-xs text-ink-muted">{p.detail}</span>
                </button>
              </li>
            ))}
          </ul>
          {search.state === 'done' && places.length > 0 && (
            <p className="px-4 py-2 text-2xs text-ink-faint">
              Search by{' '}
              <a
                className="underline underline-offset-2 hover:text-ink"
                href="https://nominatim.org/"
                target="_blank"
                rel="noreferrer"
              >
                Nominatim
              </a>
              , © OpenStreetMap contributors
            </p>
          )}
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PlaceMap
          center={center}
          sideMeters={side}
          onMove={setCenter}
          className="min-h-[180px] flex-1"
        />
        <div className="shrink-0 border-t border-line p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-6">
            <SliderField
              className="flex-1"
              label="Width of the area"
              value={side}
              min={MIN_AREA_METERS}
              max={MAX_AREA_METERS}
              step={50}
              unit=" m"
              onChange={setSide}
            />
            <div className="flex items-center justify-between gap-3 sm:justify-end">
              <span className="font-mono text-2xs tabular-nums text-ink-muted sm:hidden">
                {center ? formatLatLon(center.lat, center.lon, 4) : ''}
              </span>
              {busy ? (
                <Button onClick={stop}>Cancel</Button>
              ) : (
                <Button variant="primary" disabled={!center} onClick={() => void start()}>
                  {build.error ? 'Try again' : 'Build this place'}
                </Button>
              )}
            </div>
          </div>
          <div className="mt-2 min-h-[18px] text-xs" role="status">
            {busy && (
              <>
                <div className="atlas-progress mb-1.5" />
                <span className="text-ink-muted">{build.status}</span>
              </>
            )}
            {build.error && <span className="text-danger">{build.error}</span>}
            {!busy && !build.error && (
              <span className="hidden font-mono text-2xs tabular-nums text-ink-muted sm:inline">
                {center ? formatLatLon(center.lat, center.lon) : 'No place chosen yet'}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
