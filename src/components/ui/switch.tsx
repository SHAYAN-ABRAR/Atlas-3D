'use client';

import { cn } from '@/lib/utils';

interface SwitchProps {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hideLabel?: boolean;
  className?: string;
}

export function Switch({ checked, onChange, label, hideLabel, className }: SwitchProps) {
  return (
    <label
      className={cn(
        'flex cursor-pointer select-none items-center justify-between gap-3',
        className,
      )}
    >
      <span className={hideLabel ? 'sr-only' : 'text-xs text-ink-muted'}>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative h-4 w-7 shrink-0 rounded-full transition-colors duration-150',
          checked ? 'bg-accent' : 'bg-line-strong',
        )}
      >
        <span
          className={cn(
            'absolute left-0.5 top-0.5 h-3 w-3 rounded-full transition-transform duration-150 ease-swift',
            checked ? 'translate-x-3 bg-accent-fg' : 'bg-surface',
          )}
        />
      </button>
    </label>
  );
}
