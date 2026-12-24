'use client';

import {
  History,
  Layers,
  LayoutGrid,
  MapPin,
  MessageSquare,
  SlidersHorizontal,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useUIStore, type LeftTab, type PanelId } from '@/stores/ui-store';
import type { Screen } from './workspace';

export const PANELS: Record<PanelId, { label: string; icon: ReactNode }> = {
  layers: { label: 'Layers', icon: <Layers size={18} /> },
  place: { label: 'Place', icon: <MapPin size={18} /> },
  worlds: { label: 'Starter worlds', icon: <LayoutGrid size={18} /> },
  history: { label: 'History', icon: <History size={18} /> },
  design: { label: 'Design', icon: <SlidersHorizontal size={18} /> },
  assistant: { label: 'Assistant', icon: <MessageSquare size={18} /> },
};

const LEFT: LeftTab[] = ['layers', 'place', 'worlds', 'history'];
const PHONE: PanelId[] = ['layers', 'place', 'design', 'assistant'];

/** Desktop: a strip of tools at the left edge, each opening its panel beside it. */
export function ToolRail({ screen }: { screen: Screen }) {
  const leftOpen = useUIStore((s) => s.leftOpen);
  const leftTab = useUIStore((s) => s.leftTab);
  const sheet = useUIStore((s) => s.sheet);
  const { set, openPanel } = useUIStore.getState();
  const wide = screen === 'wide';

  return (
    <nav
      aria-label="Panels"
      className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2"
    >
      {LEFT.map((id) => {
        const active = wide ? leftOpen && leftTab === id : sheet === id;
        return (
          <Tooltip key={id} label={PANELS[id].label} side="right">
            <button
              type="button"
              aria-label={PANELS[id].label}
              aria-expanded={active}
              onClick={() => {
                if (!active) openPanel(id);
                else set(wide ? { leftOpen: false } : { sheet: null });
              }}
              className={cn(
                'relative flex h-9 w-9 items-center justify-center rounded transition-colors',
                'before:absolute before:-left-1.5 before:h-5 before:w-0.5 before:bg-accent before:transition-opacity',
                active
                  ? 'bg-overlay text-ink before:opacity-100'
                  : 'text-ink-faint before:opacity-0 hover:bg-raised hover:text-ink',
              )}
            >
              {PANELS[id].icon}
            </button>
          </Tooltip>
        );
      })}
    </nav>
  );
}

/** Phone: the same panels as tabs at the bottom edge, opening as sheets. */
export function TabBar() {
  const sheet = useUIStore((s) => s.sheet);
  const { set, openPanel } = useUIStore.getState();
  return (
    <nav
      aria-label="Panels"
      className="flex shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      {PHONE.map((id) => {
        const active = sheet === id;
        return (
          <button
            key={id}
            type="button"
            aria-expanded={active}
            onClick={() => (active ? set({ sheet: null }) : openPanel(id))}
            className={cn(
              'relative flex h-14 flex-1 flex-col items-center justify-center gap-1 text-2xs',
              'before:absolute before:inset-x-5 before:top-0 before:h-0.5 before:bg-accent',
              active ? 'font-semibold text-ink' : 'text-ink-faint before:opacity-0',
            )}
          >
            {PANELS[id].icon}
            {PANELS[id].label}
          </button>
        );
      })}
    </nav>
  );
}
