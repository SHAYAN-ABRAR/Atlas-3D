'use client';

import { MapPin, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { portalRoot } from '@/components/ui/popover';
import { buildActions, type AppAction } from '@/config/actions';
import { parseCoordinates } from '@/lib/geo';
import { cn } from '@/lib/utils';
import { geocoderEnabled } from '@/services/geocode';
import { useUIStore } from '@/stores/ui-store';

export function CommandPalette() {
  const open = useUIStore((s) => s.paletteOpen);
  if (!open || typeof document === 'undefined') return null;
  return createPortal(<Palette />, portalRoot());
}

/** One field for both jobs: run a command, or take what was typed to the map. */
function Palette() {
  const close = () => useUIStore.getState().set({ paletteOpen: false });
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const actions = useMemo(() => buildActions(), []);

  // Give focus back to whatever had it.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => before?.focus?.({ preventScroll: true });
  }, []);

  const rows = useMemo(() => {
    const text = query.trim();
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = actions.filter((a) => {
      const hay = `${a.title} ${a.group} ${a.keywords ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    if (!text || (!geocoderEnabled && !parseCoordinates(text))) return matches;
    const place: AppAction = {
      id: 'find-place',
      title: parseCoordinates(text) ? `Go to ${text}` : `Find “${text}” on the map`,
      group: 'Places',
      run: () => useUIStore.getState().set({ placeOpen: true, placeQuery: text }),
    };
    // A command that starts with the typed words is what was meant; otherwise it is a place.
    const exact = matches.some((a) => a.title.toLowerCase().startsWith(text.toLowerCase()));
    return exact ? [...matches, place] : [place, ...matches];
  }, [actions, query]);

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index, rows]);

  const run = (action?: AppAction) => {
    if (!action) return;
    close();
    // Let the palette close before the action mutates heavy state.
    requestAnimationFrame(() => action.run());
  };

  let group = '';
  return (
    <div
      className="fixed inset-0 z-[92] bg-black/40 px-3 pt-[9vh]"
      onPointerDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search places and commands"
        className="mx-auto w-full max-w-[560px] overflow-hidden rounded-xl bg-surface text-ink shadow-float"
      >
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search size={16} className="shrink-0 text-ink-faint" />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="palette-list"
            aria-activedescendant={rows[index] ? `palette-${rows[index].id}` : undefined}
            aria-label="Place, coordinates or command"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setIndex((i) => Math.min(rows.length - 1, i + 1));
              else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
              else if (e.key === 'Enter') run(rows[index]);
              else if (e.key === 'Escape') close();
              else if (e.key !== 'Tab') return;
              e.preventDefault();
              e.stopPropagation();
            }}
            placeholder="Find a place or a command"
            className="h-12 min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-ink-faint"
          />
        </div>
        <div
          ref={listRef}
          id="palette-list"
          role="listbox"
          aria-label="Results"
          className="max-h-[56vh] overflow-y-auto py-1.5"
        >
          {rows.length === 0 && (
            <p className="px-4 py-6 text-sm text-ink-muted">
              No command matches. Paste coordinates to go to a place.
            </p>
          )}
          {rows.map((a, i) => {
            const heading = a.group !== group && (group = a.group);
            return (
              <div key={a.id}>
                {heading && (
                  <div className="px-4 pb-1 pt-2.5 text-xs text-ink-faint">{heading}</div>
                )}
                <button
                  type="button"
                  id={`palette-${a.id}`}
                  role="option"
                  aria-selected={i === index}
                  tabIndex={-1}
                  data-active={i === index}
                  onPointerMove={() => setIndex(i)}
                  onClick={() => run(a)}
                  className={cn(
                    'relative flex w-full items-center gap-2 px-4 py-1.5 text-left text-sm',
                    i === index
                      ? 'bg-overlay text-ink before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent'
                      : 'text-ink-muted',
                  )}
                >
                  {a.id === 'find-place' && <MapPin size={14} className="shrink-0" />}
                  <span className="min-w-0 flex-1 truncate">{a.title}</span>
                  {a.shortcut && (
                    <kbd className="shrink-0 font-mono text-2xs text-ink-faint">{a.shortcut}</kbd>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
