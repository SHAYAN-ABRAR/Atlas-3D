'use client';

import { timeAgo } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';

export function HistoryPanel() {
  const past = useProjectStore((s) => s.past);
  const future = useProjectStore((s) => s.future);
  const { jumpTo, redo } = useProjectStore.getState();

  if (!past.length && !future.length)
    return (
      <p className="px-4 py-3 text-sm text-ink-muted">
        Every change you make is listed here. Pick one to go back to the world as it was before it.
      </p>
    );

  const forward = (steps: number) => {
    for (let i = 0; i < steps; i++) redo();
  };

  return (
    <ol className="relative py-2 before:absolute before:bottom-4 before:left-[19px] before:top-4 before:w-px before:bg-line-strong">
      {past.map((entry, i) => (
        <li key={`${entry.at}-${i}`}>
          <button
            type="button"
            onClick={() => jumpTo(i)}
            title="Go back to before this change"
            className="flex w-full items-center gap-3 px-4 py-1.5 text-left hover:bg-raised"
          >
            <span className="relative z-10 h-[7px] w-[7px] shrink-0 rounded-full border border-ink-faint bg-surface" />
            <span className="min-w-0 flex-1 truncate text-sm text-ink-muted">{entry.label}</span>
            <span className="shrink-0 text-xs tabular-nums text-ink-faint">
              {timeAgo(entry.at)}
            </span>
          </button>
        </li>
      ))}
      <li className="flex items-center gap-3 px-4 py-1.5" aria-current="step">
        <span className="relative z-10 h-[7px] w-[7px] shrink-0 bg-accent" />
        <span className="text-sm font-semibold text-ink">Now</span>
      </li>
      {future.map((entry, i) => (
        <li key={`f-${entry.at}-${i}`}>
          <button
            type="button"
            onClick={() => forward(i + 1)}
            title="Redo up to and including this change"
            className="flex w-full items-center gap-3 px-4 py-1.5 text-left hover:bg-raised"
          >
            <span className="relative z-10 h-[7px] w-[7px] shrink-0 rounded-full border border-dashed border-ink-faint bg-surface" />
            <span className="min-w-0 flex-1 truncate text-sm text-ink-faint">{entry.label}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
