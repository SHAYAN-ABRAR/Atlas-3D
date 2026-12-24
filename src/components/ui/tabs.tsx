'use client';

import { useRef, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';

interface TabsProps<T extends string> {
  label: string;
  value: T;
  onChange: (v: T) => void;
  tabs: { value: T; label: string }[];
  className?: string;
}

/** Underlined tab strip. Arrow keys move between tabs. */
export function Tabs<T extends string>({ label, value, onChange, tabs, className }: TabsProps<T>) {
  const list = useRef<HTMLDivElement>(null);
  const move = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = tabs.findIndex((t) => t.value === value);
    const next = (i + step + tabs.length) % tabs.length;
    onChange(tabs[next].value);
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onKeyDown={move}
      className={cn('flex items-stretch gap-4', className)}
    >
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={value === t.value}
          tabIndex={value === t.value ? 0 : -1}
          onClick={() => onChange(t.value)}
          className={cn(
            'relative h-full text-sm transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-0.5',
            value === t.value
              ? 'font-semibold text-ink after:bg-accent'
              : 'text-ink-faint hover:text-ink',
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
