'use client';

import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Camera,
  Clapperboard,
  Footprints,
  Grid3x3,
  Map as MapIcon,
  Maximize2,
  Minus,
  MoreHorizontal,
  Orbit,
  Plus,
  Scan,
  Send,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { IconButton } from '@/components/ui/button';
import { DropdownMenu, type MenuItem } from '@/components/ui/menu';
import { Tooltip } from '@/components/ui/tooltip';
import { emit, touchInput, viewportRuntime } from '@/lib/bus';
import { cn } from '@/lib/utils';
import { useUIStore, type CameraMode } from '@/stores/ui-store';
import type { Screen } from './workspace';

const MODES: { mode: CameraMode; label: string; icon: ReactNode; key: string }[] = [
  { mode: 'orbit', label: 'Orbit', icon: <Orbit size={15} />, key: '1' },
  { mode: 'walk', label: 'Walk', icon: <Footprints size={15} />, key: '2' },
  { mode: 'fly', label: 'Fly', icon: <Send size={15} />, key: '3' },
];

const bar = 'pointer-events-auto flex items-center rounded border border-line-strong bg-surface';
const Rule = () => <span className="h-5 w-px bg-line-strong" aria-hidden />;

function useBookmarkItems(): (MenuItem | 'separator')[] {
  const bookmarks = useUIStore((s) => s.bookmarks);
  const { removeBookmark } = useUIStore.getState();
  return [
    {
      label: 'Save this view',
      hint: '⇧ B',
      onClick: () => window.dispatchEvent(new Event('atlas:bookmark-camera')),
    },
    ...(bookmarks.length
      ? [
          'separator' as const,
          ...bookmarks.map((b) => ({
            label: b.name,
            onClick: () => emit('camera:pose', { position: b.position, target: b.target }),
          })),
          'separator' as const,
          {
            label: 'Delete all saved views',
            icon: <Trash2 size={14} />,
            danger: true,
            onClick: () => bookmarks.forEach((b) => removeBookmark(b.id)),
          },
        ]
      : []),
  ];
}

/** Camera modes and view tools, along the top edge of the scene. */
export function ViewportToolbar({ screen }: { screen: Screen }) {
  const cameraMode = useUIStore((s) => s.cameraMode);
  const showGrid = useUIStore((s) => s.showGrid);
  const { set } = useUIStore.getState();
  const bookmarks = useBookmarkItems();
  const phone = screen === 'compact';

  const tools = [
    {
      label: 'Show everything',
      shortcut: 'F',
      icon: <Scan size={16} />,
      run: () => emit('camera:frame'),
    },
    {
      label: 'Fly-through tour',
      icon: <Clapperboard size={16} />,
      run: () => emit('camera:flythrough'),
    },
    {
      label: 'Grid',
      shortcut: 'G',
      icon: <Grid3x3 size={16} />,
      active: showGrid,
      run: () => set({ showGrid: !showGrid }),
    },
    { label: 'Save a picture', icon: <Camera size={16} />, run: () => emit('viewport:screenshot') },
    {
      label: 'Full screen',
      shortcut: '⇧ F',
      icon: <Maximize2 size={16} />,
      run: () => emit('viewport:fullscreen'),
    },
  ];

  return (
    <div role="toolbar" aria-label="View" className={cn(bar, 'absolute left-3 top-3 h-9')}>
      <div role="radiogroup" aria-label="Camera" className="flex p-0.5">
        {MODES.map(({ mode, label, icon, key }) => (
          <Tooltip key={mode} label={`${label} camera`} shortcut={key}>
            <button
              type="button"
              role="radio"
              aria-checked={cameraMode === mode}
              aria-label={label}
              onClick={() => set({ cameraMode: mode })}
              className={cn(
                'flex h-[30px] items-center gap-1.5 rounded-[3px] px-2.5 text-xs transition-colors',
                cameraMode === mode
                  ? 'bg-accent font-semibold text-accent-fg'
                  : 'text-ink-muted hover:bg-overlay hover:text-ink',
              )}
            >
              {icon}
              {(!phone || cameraMode === mode) && label}
            </button>
          </Tooltip>
        ))}
      </div>
      <Rule />
      {phone ? (
        <DropdownMenu
          align="left"
          width={220}
          trigger={({ toggle, open, ref }) => (
            <IconButton
              ref={ref}
              label="View tools"
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={toggle}
            >
              <MoreHorizontal size={16} />
            </IconButton>
          )}
          items={[
            ...tools.map((t) => ({ label: t.label, icon: t.icon, onClick: t.run })),
            'separator',
            ...bookmarks.map((b) => (b === 'separator' ? b : { ...b, hint: undefined })),
          ]}
        />
      ) : (
        <div className="flex px-0.5">
          {tools.slice(0, 3).map((t) => (
            <IconButton
              key={t.label}
              label={t.label}
              shortcut={t.shortcut}
              active={t.active}
              onClick={t.run}
            >
              {t.icon}
            </IconButton>
          ))}
          <DropdownMenu
            align="left"
            width={220}
            trigger={({ toggle, open, ref }) => (
              <IconButton
                ref={ref}
                label="Saved views"
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={toggle}
              >
                <Bookmark size={16} />
              </IconButton>
            )}
            items={bookmarks}
          />
          {tools.slice(3).map((t) => (
            <IconButton key={t.label} label={t.label} shortcut={t.shortcut} onClick={t.run}>
              {t.icon}
            </IconButton>
          ))}
        </div>
      )}
    </div>
  );
}

/** Re-reads the live camera a few times a second. */
function useLiveView(ms = 120) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return viewportRuntime;
}

/** Degrees clockwise from north. */
export const bearing = (heading: number) => (((180 - (heading * 180) / Math.PI) % 360) + 360) % 360;

function Compass() {
  const { cameraHeading } = useLiveView(80);
  return (
    <IconButton label="Face north" side="left" onClick={() => emit('camera:north')}>
      <svg
        width="20"
        height="20"
        viewBox="0 0 20 20"
        aria-hidden
        style={{ rotate: `${-bearing(cameraHeading)}deg` }}
      >
        <path d="M10 1.5 13.4 10H6.6Z" className="fill-accent-ink" />
        <path d="M10 18.5 6.6 10h6.8Z" className="fill-ink-faint" />
      </svg>
    </IconButton>
  );
}

/** Compass, zoom and the switch for the overview map, stacked in the corner. */
export function NavigationControls({ showMapToggle }: { showMapToggle: boolean }) {
  const orbit = useUIStore((s) => s.cameraMode === 'orbit');
  const showMinimap = useUIStore((s) => s.showMinimap);
  const { set } = useUIStore.getState();
  return (
    <div
      role="group"
      aria-label="Navigate"
      className="pointer-events-auto flex flex-col divide-y divide-line rounded border border-line-strong bg-surface"
    >
      <Compass />
      {orbit && (
        <>
          <IconButton label="Zoom in" side="left" onClick={() => emit('camera:zoom', 0.68)}>
            <Plus size={16} />
          </IconButton>
          <IconButton label="Zoom out" side="left" onClick={() => emit('camera:zoom', 1.47)}>
            <Minus size={16} />
          </IconButton>
        </>
      )}
      {showMapToggle && (
        <IconButton
          label="Overview map"
          shortcut="M"
          side="left"
          active={showMinimap}
          onClick={() => set({ showMinimap: !showMinimap })}
        >
          <MapIcon size={16} />
        </IconButton>
      )}
    </div>
  );
}

const NICE = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

/** Ground distance at the point the camera turns around. */
export function ScaleBar() {
  const { cameraTarget, cameraPosition } = useLiveView();
  if (!cameraTarget) return null;
  const canvas = document.querySelector('#viewport-canvas-wrap canvas');
  const height = canvas?.clientHeight ?? 700;
  const distance = Math.hypot(...cameraTarget.map((v, i) => v - cameraPosition[i]));
  const perPixel = (2 * distance * Math.tan((22.5 * Math.PI) / 180)) / height;
  const metres = NICE.find((n) => n / perPixel >= 56) ?? 1000;
  return (
    <div
      // On phones the data credits run along the very bottom edge.
      className="pointer-events-none absolute bottom-3 left-3 text-white [text-shadow:0_0_3px_rgb(0_0_0/0.7)] max-md:bottom-7"
      aria-label={`Scale: ${metres} metres`}
    >
      <div className="font-mono text-2xs tabular-nums">
        {metres < 1000 ? `${metres} m` : `${metres / 1000} km`}
      </div>
      <div
        className="mt-0.5 h-1.5 border-x border-b border-white shadow-[0_1px_1px_rgb(0_0_0/0.5)]"
        style={{ width: metres / perPixel }}
      />
    </div>
  );
}

/** Frame timings, for whoever wants them on screen. */
export function PerformanceReadout() {
  const show = useUIStore((s) => s.showPerf);
  return show ? <Readout /> : null;
}
function Readout() {
  const r = useLiveView(250);
  return (
    <dl className="pointer-events-none absolute left-3 top-14 grid grid-cols-[auto_auto] gap-x-3 rounded border border-line-strong bg-surface px-2.5 py-1.5 text-2xs text-ink-muted">
      {[
        ['Frames per second', r.fps.toFixed(0)],
        ['Frame time', `${r.frameMs.toFixed(1)} ms`],
        ['Draw calls', String(r.drawCalls)],
        ['Triangles', `${(r.triangles / 1000).toFixed(0)}k`],
        ['Meshes, textures', `${r.geometries}, ${r.textures}`],
      ].map(([label, value]) => (
        <div key={label} className="contents">
          <dt>{label}</dt>
          <dd className="text-right font-mono tabular-nums text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Says how to drive the current camera, once, then gets out of the way. */
export function CameraHint({ touch }: { touch: boolean }) {
  const mode = useUIStore((s) => s.cameraMode);
  const hintSeen = useUIStore((s) => s.hintSeen);
  const [shown, setShown] = useState<CameraMode | 'tour' | null>(null);
  const touring = useLiveView(300).flythrough;

  useEffect(() => {
    if (touring) {
      setShown('tour');
      return;
    }
    if (mode === 'orbit' && useUIStore.getState().hintSeen) {
      setShown(null);
      return;
    }
    setShown(mode);
    const hide = () => setShown(null);
    const timer = setTimeout(() => {
      hide();
      if (mode === 'orbit') useUIStore.getState().set({ hintSeen: true });
    }, 9000);
    document.addEventListener('pointerlockchange', hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerlockchange', hide);
    };
  }, [mode, touring]);

  if (!shown || (shown === 'orbit' && hintSeen)) return null;
  const text = {
    orbit: touch
      ? 'Drag to turn, two fingers to move, pinch to zoom'
      : 'Drag to turn, right-drag to move, scroll to zoom',
    walk: touch
      ? 'Drag to look around, use the stick to walk'
      : 'Click to look around. W A S D to walk, Shift to run, Space to jump, Esc to get the pointer back',
    fly: touch
      ? 'Drag to look around, use the stick and arrows to fly'
      : 'Click to look around. W A S D to fly, E and Q for up and down, Shift for speed, Esc to get the pointer back',
    tour: 'Fly-through tour. Touch or press anything to take over',
  }[shown];
  return (
    <p className="pointer-events-none absolute inset-x-3 bottom-3 mx-auto w-fit max-w-[calc(100%-7rem)] rounded bg-ink px-3 py-1.5 text-center text-xs text-bg">
      {text}
    </p>
  );
}

const STICK = 52;

/** Walking and flying without a keyboard. */
export function TouchControls() {
  const mode = useUIStore((s) => s.cameraMode);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const id = useRef(-1);

  const release = () => {
    id.current = -1;
    touchInput.x = touchInput.y = 0;
    setKnob({ x: 0, y: 0 });
  };
  useEffect(
    () => () => {
      touchInput.x = touchInput.y = touchInput.lift = 0;
    },
    [mode],
  );
  if (mode === 'orbit') return null;

  const steer = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - box.left - box.width / 2) / STICK;
    let y = (e.clientY - box.top - box.height / 2) / STICK;
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    }
    touchInput.x = Math.abs(x) < 0.12 ? 0 : x;
    touchInput.y = Math.abs(y) < 0.12 ? 0 : y;
    setKnob({ x, y });
  };
  const lift = (direction: number) => ({
    onPointerDown: () => (touchInput.lift = direction),
    onPointerUp: () => (touchInput.lift = 0),
    onPointerLeave: () => (touchInput.lift = 0),
    onPointerCancel: () => (touchInput.lift = 0),
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  });
  const button =
    'pointer-events-auto flex h-12 w-12 touch-none items-center justify-center rounded border border-line-strong bg-surface text-ink active:bg-overlay';

  return (
    <>
      <div
        role="application"
        aria-label="Movement stick"
        className="pointer-events-auto absolute bottom-6 left-5 h-[124px] w-[124px] touch-none rounded-full border border-white/60 bg-black/30"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          id.current = e.pointerId;
          steer(e);
        }}
        onPointerMove={(e) => e.pointerId === id.current && steer(e)}
        onPointerUp={release}
        onPointerCancel={release}
      >
        <span
          className="absolute left-1/2 top-1/2 h-12 w-12 rounded-full bg-white/85"
          style={{
            transform: `translate(calc(-50% + ${knob.x * STICK}px), calc(-50% + ${knob.y * STICK}px))`,
          }}
        />
      </div>
      <div className="absolute bottom-6 right-16 flex flex-col gap-2">
        {mode === 'fly' ? (
          <>
            <button type="button" aria-label="Rise" className={button} {...lift(1)}>
              <ArrowUp size={18} />
            </button>
            <button type="button" aria-label="Sink" className={button} {...lift(-1)}>
              <ArrowDown size={18} />
            </button>
          </>
        ) : (
          <button type="button" aria-label="Jump" className={button} {...lift(1)}>
            <ArrowUp size={18} />
          </button>
        )}
      </div>
    </>
  );
}
