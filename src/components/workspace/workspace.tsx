'use client';

import { Leva } from 'leva';
import { X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useDropzone } from 'react-dropzone';
import { IconButton } from '@/components/ui/button';
import { SceneBoundary } from '@/components/ui/scene-boundary';
import { Tabs } from '@/components/ui/tabs';
import { buildActions } from '@/config/actions';
import { useAutosave } from '@/hooks/use-autosave';
import { useGeneratedWorld } from '@/hooks/use-generated-world';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { arrival, on } from '@/lib/bus';
import { clamp, cn } from '@/lib/utils';
import { getProject, loadLocal, putProject, saveLocal } from '@/services/db';
import { importFile } from '@/services/map-import';
import { useChatStore } from '@/stores/chat-store';
import { useProjectStore } from '@/stores/project-store';
import { WIDE_QUERY, useUIStore, type PanelId, type RightTab } from '@/stores/ui-store';
import { Activity } from './activity';
import { Assistant } from './assistant';
import { CommandPalette } from './command-palette';
import { HistoryPanel } from './history-panel';
import { Inspector } from './inspector';
import { LayersPanel } from './layers-panel';
import { MiniMap } from './minimap';
import { Notices } from './notices';
import { SettingsDialog, ShortcutsOverlay } from './overlays';
import { PlaceDialog } from './place-dialog';
import { PlacePanel } from './place-panel';
import { Credits, TelemetryBar } from './telemetry';
import { PANELS, TabBar, ToolRail } from './tool-rail';
import { TopBar } from './top-bar';
import {
  CameraHint,
  NavigationControls,
  PerformanceReadout,
  ScaleBar,
  TouchControls,
  ViewportToolbar,
} from './viewport-controls';
import { WorldsPanel } from './worlds-panel';

/**
 * wide: panels sit beside the scene. medium: they open over it from the
 * sides. compact: they rise from the bottom, and tabs replace the rail.
 */
export type Screen = 'wide' | 'medium' | 'compact';

const Viewport = dynamic(() => import('@/three/viewport'), {
  ssr: false,
  loading: () => <Waiting text="Starting the renderer" />,
});

function Waiting({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center" role="status">
      <div className="w-44">
        <div className="atlas-progress" />
        <p className="mt-2 text-xs text-ink-faint">{text}</p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Panels                                                              */
/* ------------------------------------------------------------------ */

const CONTENT: Record<PanelId, () => ReactNode> = {
  layers: () => <LayersPanel />,
  place: () => <PlacePanel />,
  worlds: () => <WorldsPanel />,
  history: () => <HistoryPanel />,
  design: () => <Inspector />,
  assistant: () => <Assistant />,
};

const isRight = (id: PanelId) => id === 'design' || id === 'assistant';

function RightTabs({ id }: { id: RightTab }) {
  const { openPanel } = useUIStore.getState();
  return (
    <Tabs<RightTab>
      label="Design and assistant"
      className="h-full"
      value={id}
      onChange={openPanel}
      tabs={[
        { value: 'design', label: 'Design' },
        { value: 'assistant', label: 'Assistant' },
      ]}
    />
  );
}

function Panel({ id, onClose }: { id: PanelId; onClose: () => void }) {
  return (
    <section aria-label={PANELS[id].label} className="flex h-full min-h-0 flex-col bg-surface">
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-line pl-4 pr-1.5">
        {isRight(id) ? (
          <RightTabs id={id as RightTab} />
        ) : (
          <h2 className="text-sm font-semibold text-ink">{PANELS[id].label}</h2>
        )}
        <IconButton label="Close panel" size="icon-sm" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </header>
      <div
        className={cn(
          'min-h-0 flex-1',
          id === 'assistant' ? 'overflow-hidden' : 'overflow-y-auto pt-2',
          id === 'design' && 'pt-0',
        )}
      >
        {CONTENT[id]()}
      </div>
    </section>
  );
}

/** Drag handle on the inner edge of a docked panel. Double-click restores its size. */
function Resizer({
  label,
  edge,
  value,
  range,
  initial,
  onChange,
}: {
  label: string;
  edge: 'left' | 'right' | 'top';
  value: number;
  range: [number, number];
  initial: number;
  onChange: (v: number) => void;
}) {
  const start = useRef<{ at: number; value: number } | null>(null);
  const position = (e: PointerEvent) => (edge === 'top' ? e.clientY : e.clientX);
  const sign = edge === 'right' ? 1 : -1;
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={edge === 'top' ? 'horizontal' : 'vertical'}
      aria-valuenow={value}
      aria-valuemin={range[0]}
      aria-valuemax={range[1]}
      tabIndex={0}
      onDoubleClick={() => onChange(initial)}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { at: position(e), value };
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (s) onChange(clamp(s.value + (position(e) - s.at) * sign, ...range));
      }}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -16, ArrowUp: -16, ArrowRight: 16, ArrowDown: 16 }[e.key];
        if (!step) return;
        e.preventDefault();
        onChange(clamp(value + step * sign, ...range));
      }}
      className={cn(
        'absolute z-10 touch-none transition-colors hover:bg-accent focus-visible:bg-accent active:bg-accent',
        edge === 'top'
          ? 'inset-x-0 -top-px h-[3px] cursor-row-resize'
          : cn('inset-y-0 w-[3px] cursor-col-resize', edge === 'right' ? '-right-px' : '-left-px'),
      )}
    />
  );
}

/** A panel that slides open beside the scene. Its content keeps its width while it does. */
function Dock({
  side,
  open,
  width,
  children,
  resizer,
}: {
  side: 'left' | 'right';
  open: boolean;
  width: number;
  children: ReactNode;
  resizer: ReactNode;
}) {
  // Stay mounted until the closing slide is over.
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setShown(true);
      return;
    }
    const timer = setTimeout(() => setShown(false), 220);
    return () => clearTimeout(timer);
  }, [open]);
  const [resizing, setResizing] = useState(false);
  return (
    <aside
      onPointerDownCapture={(e) =>
        (e.target as HTMLElement).getAttribute('role') === 'separator' && setResizing(true)
      }
      onPointerUpCapture={() => setResizing(false)}
      className={cn(
        'relative shrink-0 overflow-hidden bg-surface',
        !resizing && 'transition-[width] duration-200 ease-swift',
        open && (side === 'left' ? 'border-r border-line' : 'border-l border-line'),
      )}
      style={{ width: open ? width : 0 }}
      inert={open ? undefined : ('' as unknown as boolean)}
    >
      <div
        className={cn('absolute inset-y-0', side === 'left' ? 'right-0' : 'left-0')}
        style={{ width: width - 1 }}
      >
        {(open || shown) && children}
      </div>
      {open && resizer}
    </aside>
  );
}

const SHEET_WIDTH = 300;
const SHEET_HEIGHT = 'min(55dvh, 460px)';

/** On smaller screens, one panel at a time over the scene. */
function Sheet({ screen }: { screen: Screen }) {
  const sheet = useUIStore((s) => s.sheet);
  const { set } = useUIStore.getState();
  if (!sheet || screen === 'wide') return null;
  const close = () => set({ sheet: null });
  const compact = screen === 'compact';
  return (
    <div
      className={cn(
        'absolute z-30 bg-surface shadow-float',
        compact
          ? 'inset-x-0 bottom-0 rounded-t-xl [&>section]:overflow-hidden [&>section]:rounded-t-xl'
          : cn('inset-y-0', isRight(sheet) ? 'right-0' : 'left-0'),
      )}
      style={compact ? { height: SHEET_HEIGHT } : { width: SHEET_WIDTH }}
    >
      <Panel id={sheet} onClose={close} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Studio                                                              */
/* ------------------------------------------------------------------ */

/** Opens the project this browser last worked on, or a new one. */
function useProject(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const store = useProjectStore.getState();
      const currentId = loadLocal<string | null>('current-project', null);
      const record = currentId ? await getProject(currentId).catch(() => undefined) : undefined;
      if (cancelled) return;
      if (record) {
        store.loadProject(record);
        useChatStore.getState().loadFor(record.id);
      } else {
        const id = store.newProject();
        saveLocal('current-project', id);
        const fresh = store.toRecord(null);
        if (fresh) await putProject(fresh).catch(() => undefined);
        useChatStore.getState().loadFor(id);
      }
      if (!cancelled) setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return ready;
}

/** Notes in the console whenever the world has been rebuilt. */
function useBuildLog() {
  const { gen } = useGeneratedWorld();
  useEffect(() => {
    const { buildings } = gen.stats;
    useProjectStore
      .getState()
      .log(
        'info',
        `World built in ${gen.ms.toFixed(0)} ms, ${buildings.toLocaleString()} buildings`,
      );
  }, [gen]);
}

export default function Workspace() {
  const ready = useProject();
  if (!ready)
    return (
      <div className="h-dvh bg-bg">
        <Waiting text="Opening your project" />
      </div>
    );
  return <Studio />;
}

function Studio() {
  const wide = useMediaQuery(WIDE_QUERY);
  const compact = useMediaQuery('(max-width: 767px)');
  const touch = useMediaQuery('(pointer: coarse)');
  const screen: Screen = wide ? 'wide' : compact ? 'compact' : 'medium';

  const leftOpen = useUIStore((s) => s.leftOpen);
  const rightOpen = useUIStore((s) => s.rightOpen);
  const bottomOpen = useUIStore((s) => s.bottomOpen);
  const leftWidth = useUIStore((s) => s.leftWidth);
  const rightWidth = useUIStore((s) => s.rightWidth);
  const bottomHeight = useUIStore((s) => s.bottomHeight);
  const leftTab = useUIStore((s) => s.leftTab);
  const rightTab = useUIStore((s) => s.rightTab);
  const showTuning = useUIStore((s) => s.showTuning);
  const showMinimap = useUIStore((s) => s.showMinimap);
  const sheet = useUIStore((s) => s.sheet);
  const { set } = useUIStore.getState();
  const { world, gen } = useGeneratedWorld();
  const viewportWrapRef = useRef<HTMLDivElement>(null);
  // Controls keep to the part of the scene that an open sheet leaves visible.
  const covered =
    !sheet || wide
      ? undefined
      : compact
        ? { bottom: SHEET_HEIGHT }
        : isRight(sheet)
          ? { right: SHEET_WIDTH }
          : { left: SHEET_WIDTH };

  useShortcuts();
  useAutosave();
  useBuildLog();

  // Finish what the landing page started, now that its progress can be shown.
  useEffect(() => {
    const { file, place } = arrival;
    arrival.file = arrival.place = null;
    if (file) void importFile(file);
    else if (place !== null) set({ placeOpen: true, placeQuery: place });
  }, [set]);

  // A panel left open over the scene has no place on a wide screen.
  useEffect(() => {
    if (screen === 'wide') set({ sheet: null });
  }, [screen, set]);

  // ---- Camera bookmark event (from Shift+B and the toolbar). ----
  useEffect(() => {
    const handler = () =>
      buildActions()
        .find((a) => a.id === 'cam-bookmark')
        ?.run();
    window.addEventListener('atlas:bookmark-camera', handler);
    return () => window.removeEventListener('atlas:bookmark-camera', handler);
  }, []);

  // ---- Fullscreen for the viewport wrapper. ----
  useEffect(
    () =>
      on('viewport:fullscreen', () => {
        const el = viewportWrapRef.current;
        if (!el) return;
        const refused = () =>
          useProjectStore.getState().log('warn', 'This browser does not allow full screen here.');
        if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
        else if (el.requestFullscreen) el.requestFullscreen().catch(refused);
        else refused();
      }),
    [],
  );

  // ---- Drop a map or a project anywhere on the scene. ----
  const onDrop = useCallback((files: File[]) => {
    if (files[0]) void importFile(files[0]);
  }, []);
  const { getRootProps, isDragActive } = useDropzone({ onDrop, noClick: true, noKeyboard: true });

  return (
    <div className="flex h-dvh select-none flex-col overflow-hidden bg-bg text-ink">
      <Leva hidden={!showTuning} collapsed titleBar={{ title: 'Lens' }} />
      <TopBar screen={screen} />

      <div className="relative flex min-h-0 flex-1">
        {screen !== 'compact' && <ToolRail screen={screen} />}
        {wide && (
          <Dock
            side="left"
            open={leftOpen}
            width={leftWidth}
            resizer={
              <Resizer
                label="Left panel width"
                edge="right"
                value={leftWidth}
                range={[232, 420]}
                initial={272}
                onChange={(v) => set({ leftWidth: v })}
              />
            }
          >
            <Panel id={leftTab} onClose={() => set({ leftOpen: false })} />
          </Dock>
        )}

        <div className="relative flex min-w-0 flex-1 flex-col">
          <main
            {...getRootProps({
              ref: viewportWrapRef,
              className: 'relative min-h-0 flex-1 bg-bg outline-none',
              // The dropzone would make this a second tab stop around the canvas.
              tabIndex: -1,
              role: undefined,
              'aria-label': '3D scene',
            })}
          >
            <SceneBoundary>
              <Viewport />
            </SceneBoundary>
            <div className="pointer-events-none absolute inset-0 overflow-hidden" style={covered}>
              <ViewportToolbar screen={screen} />
              <PerformanceReadout />
              <ScaleBar />
              <div className="absolute bottom-3 right-3 flex items-end gap-2">
                {showMinimap && screen === 'wide' && <MiniMap />}
                <NavigationControls showMapToggle={screen === 'wide'} />
              </div>
              {touch && !sheet && <TouchControls />}
              <CameraHint touch={touch} />
              {compact && (
                <Credits
                  gen={gen}
                  world={world}
                  className="pointer-events-auto absolute bottom-0 left-0 max-w-[70%] bg-surface/85 px-1.5 py-0.5 text-ink-muted"
                />
              )}
              <Notices />
            </div>
            {isDragActive && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-accent bg-black/40">
                <p className="rounded bg-surface px-4 py-2.5 text-sm text-ink">
                  Drop a map image or an .atlas3d project
                </p>
              </div>
            )}
          </main>

          {screen !== 'compact' && bottomOpen && (
            <div
              className="relative shrink-0 border-t border-line"
              style={{ height: bottomHeight }}
            >
              <Resizer
                label="Activity height"
                edge="top"
                value={bottomHeight}
                range={[120, 380]}
                initial={184}
                onChange={(v) => set({ bottomHeight: v })}
              />
              <Activity />
            </div>
          )}
          {screen === 'medium' && <Sheet screen={screen} />}
        </div>

        {wide && (
          <Dock
            side="right"
            open={rightOpen}
            width={rightWidth}
            resizer={
              <Resizer
                label="Right panel width"
                edge="left"
                value={rightWidth}
                range={[264, 460]}
                initial={300}
                onChange={(v) => set({ rightWidth: v })}
              />
            }
          >
            <Panel id={rightTab} onClose={() => set({ rightOpen: false })} />
          </Dock>
        )}
        {screen === 'compact' && <Sheet screen={screen} />}
      </div>

      {compact ? <TabBar /> : <TelemetryBar />}
      <CommandPalette />
      <PlaceDialog />
      <ShortcutsOverlay />
      <SettingsDialog />
    </div>
  );
}
