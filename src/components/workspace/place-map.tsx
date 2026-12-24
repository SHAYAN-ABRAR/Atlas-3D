'use client';

import { Minus, Plus } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { IconButton } from '@/components/ui/button';
import { fromTile, metersPerPixel, toTile, type LatLon } from '@/lib/geo';
import { clamp, cn } from '@/lib/utils';

const TILE = 256;
const MIN_ZOOM = 2;
const MAX_ZOOM = 18;

/** The zoom at which a square of ground fills about 60% of the map. */
const zoomToFit = (at: LatLon, sideMeters: number, pixels: number) => {
  let zoom = MAX_ZOOM;
  while (zoom > MIN_ZOOM && sideMeters / metersPerPixel(at.lat, zoom) > pixels * 0.62) zoom--;
  return zoom;
};

interface PlaceMapProps {
  center: LatLon | null;
  sideMeters: number;
  /** Fires while the map is dragged or stepped, with its new centre. */
  onMove: (center: LatLon) => void;
  className?: string;
}

/**
 * A small slippy map with the square that will be built always at its centre.
 * Tiles come straight from OpenStreetMap and only for what is in view, as its
 * tile policy asks: https://operations.osmfoundation.org/policies/tiles/
 */
export function PlaceMap({ center, sideMeters, onMove, className }: PlaceMapProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(2);
  const [failed, setFailed] = useState(0);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const view = center ?? { lat: 22, lon: 15 };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Jump to a new place or size; leave the zoom alone while somebody pans.
  const own = useRef<LatLon | null>(null);
  useEffect(() => {
    if (!center || !size.w) return;
    if (own.current && own.current.lat === center.lat && own.current.lon === center.lon) return;
    own.current = center;
    setZoom(zoomToFit(center, sideMeters, Math.min(size.w, size.h)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center, size.w, size.h]);
  useEffect(() => {
    if (!center || !size.w) return;
    const pixels = sideMeters / metersPerPixel(center.lat, zoom);
    const room = Math.min(size.w, size.h);
    if (pixels > room * 0.92 || pixels < room * 0.16) setZoom(zoomToFit(center, sideMeters, room));
    // Only the slider brings the zoom along.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideMeters]);

  const origin = toTile(view, zoom);
  const panBy = (dx: number, dy: number) => {
    const count = 2 ** zoom;
    const x = (((origin.x + dx / TILE) % count) + count) % count;
    const next = fromTile(x, clamp(origin.y + dy / TILE, 0.02 * count, 0.98 * count), zoom);
    own.current = next;
    onMove(next);
  };
  const zoomBy = (steps: number) => setZoom((z) => clamp(z + steps, MIN_ZOOM, MAX_ZOOM));

  // React attaches wheel listeners as passive, which cannot stop the page scrolling.
  const wheel = useRef(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      wheel.current += e.deltaY;
      if (Math.abs(wheel.current) < 50) return;
      zoomBy(wheel.current > 0 ? -1 : 1);
      wheel.current = 0;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    panBy(d.x - e.clientX, d.y - e.clientY);
    drag.current = { id: d.id, x: e.clientX, y: e.clientY };
  };
  const key = (e: KeyboardEvent) => {
    const step = 40;
    const pan = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }[e.key];
    if (pan) panBy(pan[0], pan[1]);
    else if (e.key === '+' || e.key === '=') zoomBy(1);
    else if (e.key === '-') zoomBy(-1);
    else return;
    e.preventDefault();
  };

  const tiles: { key: string; url: string; left: number; top: number }[] = [];
  if (size.w) {
    const count = 2 ** zoom;
    const x0 = Math.floor(origin.x - size.w / 2 / TILE);
    const x1 = Math.floor(origin.x + size.w / 2 / TILE);
    const y0 = Math.max(0, Math.floor(origin.y - size.h / 2 / TILE));
    const y1 = Math.min(count - 1, Math.floor(origin.y + size.h / 2 / TILE));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++)
        tiles.push({
          key: `${zoom}/${x}/${y}`,
          url: `https://tile.openstreetmap.org/${zoom}/${((x % count) + count) % count}/${y}.png`,
          left: Math.round(size.w / 2 + (x - origin.x) * TILE),
          top: Math.round(size.h / 2 + (y - origin.y) * TILE),
        });
  }
  const square = center ? sideMeters / metersPerPixel(center.lat, zoom) : 0;

  return (
    <div
      ref={ref}
      role="application"
      aria-label="Map. Arrow keys move it, plus and minus zoom."
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onKeyDown={key}
      className={cn(
        'relative cursor-grab touch-none select-none overflow-hidden bg-raised active:cursor-grabbing',
        className,
      )}
    >
      {tiles.map((t) => (
        <img
          key={t.key}
          src={t.url}
          alt=""
          draggable={false}
          // The tile servers identify sites by this header.
          referrerPolicy="strict-origin-when-cross-origin"
          onError={(e) => {
            e.currentTarget.style.visibility = 'hidden';
            setFailed((n) => n + 1);
          }}
          className="pointer-events-none absolute max-w-none"
          style={{ left: t.left, top: t.top, width: TILE, height: TILE }}
        />
      ))}

      {square > 6 && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 border-2 border-accent shadow-[0_0_0_1px_#14181c,0_0_0_4000px_rgb(20_24_28/0.34)]"
          style={{ width: square, height: square }}
        />
      )}
      {center && square <= 6 && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 border-2 border-[#14181c] bg-accent"
        />
      )}

      {failed > 3 && (
        <p className="absolute inset-x-3 top-3 rounded bg-surface px-3 py-2 text-xs text-ink">
          The background map is not loading. Search and coordinates still work.
        </p>
      )}
      <div className="absolute bottom-3 right-3 flex flex-col divide-y divide-line rounded border border-line-strong bg-surface">
        <IconButton
          label="Zoom in"
          side="left"
          disabled={zoom >= MAX_ZOOM}
          onClick={() => zoomBy(1)}
        >
          <Plus size={16} />
        </IconButton>
        <IconButton
          label="Zoom out"
          side="left"
          disabled={zoom <= MIN_ZOOM}
          onClick={() => zoomBy(-1)}
        >
          <Minus size={16} />
        </IconButton>
      </div>
      <a
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
        className="absolute bottom-0 left-0 bg-surface/90 px-1.5 py-0.5 text-2xs text-ink-muted hover:text-ink"
      >
        © OpenStreetMap contributors
      </a>
    </div>
  );
}
