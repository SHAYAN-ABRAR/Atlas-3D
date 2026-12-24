'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs } from '@/components/ui/tabs';
import { useGeneratedWorld } from '@/hooks/use-generated-world';
import { viewportRuntime } from '@/lib/bus';
import { cn } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore, type BottomTab } from '@/stores/ui-store';

const LEVEL = {
  info: 'text-ink-muted',
  success: 'text-ok',
  warn: 'text-warn',
  error: 'text-danger',
} as const;

function Console() {
  const logs = useProjectStore((s) => s.logs);
  const { clearLogs } = useProjectStore.getState();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [logs]);

  return (
    <div className="relative h-full">
      <div
        ref={ref}
        className="h-full overflow-y-auto px-4 py-2 text-xs leading-5"
        tabIndex={0}
        aria-label="Console"
      >
        {logs.length === 0 && (
          <p className="text-ink-faint">Nothing has happened since you cleared this.</p>
        )}
        {logs.map((l) => (
          <div key={l.id} className="flex gap-4">
            <time className="shrink-0 font-mono text-2xs leading-5 tabular-nums text-ink-faint">
              {new Date(l.at).toLocaleTimeString([], { hour12: false })}
            </time>
            <span className={cn('min-w-0 break-words', LEVEL[l.level])}>{l.message}</span>
          </div>
        ))}
      </div>
      {logs.length > 0 && (
        <Button size="sm" onClick={clearLogs} className="absolute bottom-2 right-4">
          Clear
        </Button>
      )}
    </div>
  );
}

function Figure({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-faint">{label}</dt>
      <dd className="mt-0.5 font-mono text-base tabular-nums text-ink">
        {value}
        {unit && <span className="ml-1 text-2xs text-ink-faint">{unit}</span>}
      </dd>
    </div>
  );
}

const SAMPLES = 160;

function Performance() {
  const [, force] = useState(0);
  const samples = useRef<number[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const theme = useUIStore((s) => s.theme);

  useEffect(() => {
    const id = setInterval(() => {
      samples.current.push(viewportRuntime.fps);
      if (samples.current.length > SAMPLES) samples.current.shift();
      force((v) => v + 1);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const ratio = window.devicePixelRatio || 1;
      const [w, h] = [canvas.clientWidth, canvas.clientHeight];
      if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio);
      if (canvas.height !== Math.round(h * ratio)) canvas.height = Math.round(h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const color = (name: string) =>
        `rgb(${getComputedStyle(document.documentElement).getPropertyValue(`--${name}`)})`;
      const y = (fps: number) => h - 1 - (Math.min(fps, 75) / 75) * (h - 2);
      ctx.strokeStyle = color('line-strong');
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y(60));
      ctx.lineTo(w, y(60));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = color('ink');
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      samples.current.forEach((fps, i) => {
        const x = (i / (SAMPLES - 1)) * w;
        if (i) ctx.lineTo(x, y(fps));
        else ctx.moveTo(x, y(fps));
      });
      ctx.stroke();
    }, 250);
    return () => clearInterval(id);
  }, [theme]);

  const r = viewportRuntime;
  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto px-4 py-3 sm:flex-row sm:gap-8">
      <figure className="flex min-h-[64px] min-w-0 flex-1 flex-col">
        <figcaption className="mb-1 text-xs text-ink-faint">
          Frames per second, dashed line at 60
        </figcaption>
        <canvas ref={canvasRef} className="min-h-0 w-full flex-1" />
      </figure>
      <dl className="grid shrink-0 grid-cols-3 gap-x-8 gap-y-3 self-start">
        <Figure label="Now" value={r.fps.toFixed(0)} unit="fps" />
        <Figure label="Frame time" value={r.frameMs.toFixed(1)} unit="ms" />
        <Figure label="Draw calls" value={r.drawCalls.toLocaleString()} />
        <Figure label="Triangles" value={(r.triangles / 1000).toFixed(0)} unit="k" />
        <Figure label="Meshes" value={String(r.geometries)} />
        <Figure label="Textures" value={String(r.textures)} />
      </dl>
    </div>
  );
}

function Generation() {
  const { gen, world } = useGeneratedWorld();
  const s = gen.stats;
  return (
    <div className="h-full overflow-y-auto px-4 py-3">
      <dl className="grid grid-cols-3 gap-x-8 gap-y-4 sm:grid-cols-4 lg:grid-cols-8">
        <Figure label="Buildings" value={s.buildings.toLocaleString()} />
        <Figure label="Tallest" value={s.tallestBuilding.toFixed(0)} unit="m" />
        <Figure label="Trees" value={s.trees.toLocaleString()} />
        <Figure label="Streets" value={(s.roadLength / 1000).toFixed(2)} unit="km" />
        <Figure label="Water" value={(s.waterCoverage * 100).toFixed(0)} unit="%" />
        <Figure label="Tree cover" value={(s.greenCoverage * 100).toFixed(0)} unit="%" />
        <Figure label="Built in" value={gen.ms.toFixed(0)} unit="ms" />
        <Figure label="Seed" value={String(world.seed)} />
      </dl>
    </div>
  );
}

export function Activity() {
  const tab = useUIStore((s) => s.bottomTab);
  const { set } = useUIStore.getState();
  return (
    <section aria-label="Activity" className="flex h-full min-h-0 flex-col bg-surface">
      <div className="h-9 shrink-0 border-b border-line px-4">
        <Tabs<BottomTab>
          label="Activity"
          className="h-full"
          value={tab}
          onChange={(v) => set({ bottomTab: v })}
          tabs={[
            { value: 'console', label: 'Console' },
            { value: 'performance', label: 'Performance' },
            { value: 'generation', label: 'Generation' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1">
        {tab === 'console' && <Console />}
        {tab === 'performance' && <Performance />}
        {tab === 'generation' && <Generation />}
      </div>
    </section>
  );
}
