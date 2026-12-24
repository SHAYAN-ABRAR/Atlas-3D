'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { useProjectStore, type LogEntry } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';

const MARK = {
  success: 'bg-ok',
  warn: 'bg-warn',
  error: 'bg-danger',
  info: 'bg-ink-faint',
} as const;

/** Work under way, and the latest thing worth knowing. Everything else stays in Activity. */
export function Notices() {
  const task = useUIStore((s) => s.task);
  const logs = useProjectStore((s) => s.logs);
  const [notice, setNotice] = useState<LogEntry | null>(null);
  const seen = useRef(Date.now());

  useEffect(() => {
    // Problems found along with a result matter more than the result.
    const fresh = logs.filter((l) => l.at >= seen.current && l.level !== 'info');
    if (!fresh.length) return;
    seen.current = Date.now() + 1;
    const rank = { error: 2, warn: 1, success: 0, info: 0 };
    const next = fresh.reduce((a, b) => (rank[b.level] >= rank[a.level] ? b : a));
    setNotice(next);
  }, [logs]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.level === 'success' ? 4500 : 12000);
    return () => clearTimeout(timer);
  }, [notice]);

  if (!task && !notice) return null;
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-14 z-20 flex justify-center">
      <div
        role={notice?.level === 'error' && !task ? 'alert' : 'status'}
        className="pointer-events-auto w-full max-w-md overflow-hidden rounded-lg bg-surface text-sm text-ink shadow-float"
      >
        {task ? (
          <>
            <div className="atlas-progress" />
            <div className="flex items-center gap-3 py-2 pl-3.5 pr-2">
              <span className="min-w-0 flex-1">{task.label}</span>
              <button
                type="button"
                onClick={task.cancel}
                className="rounded px-2 py-1 text-xs text-ink-muted hover:bg-overlay hover:text-ink"
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          notice && (
            <div className="flex items-start gap-3 py-2 pl-3.5 pr-2">
              <span
                className={cn('mt-[7px] h-1.5 w-1.5 shrink-0', MARK[notice.level])}
                aria-hidden
              />
              <span className="min-w-0 flex-1 break-words py-0.5">{notice.message}</span>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setNotice(null)}
                className="rounded p-1 text-ink-faint hover:bg-overlay hover:text-ink"
              >
                <X size={14} />
              </button>
            </div>
          )
        )}
      </div>
    </div>
  );
}
