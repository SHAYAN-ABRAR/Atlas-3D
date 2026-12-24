'use client';

import { useId, useState, type CSSProperties } from 'react';
import { clamp, cn } from '@/lib/utils';

export interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  /** What one unit of the value reads as: 100 with "%" turns 0.4 into 40%. */
  scale?: number;
  unit?: string;
  digits?: number;
  className?: string;
}

/** Label, value and range. The value can be typed as well as dragged. */
export function SliderField({
  label,
  value,
  min,
  max,
  step = 0.01,
  onChange,
  scale = 1,
  unit = '',
  digits = 0,
  className,
}: SliderFieldProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = `${(value * scale).toFixed(digits)}${unit}`;

  const commit = () => {
    if (draft === null) return;
    const typed = parseFloat(draft.replace(',', '.'));
    setDraft(null);
    if (Number.isFinite(typed)) onChange(clamp(typed / scale, min, max));
  };

  return (
    <div className={cn('select-none', className)}>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-xs text-ink-muted">
          {label}
        </label>
        <input
          aria-label={`${label}, exact value`}
          inputMode="decimal"
          value={draft ?? shown}
          // Selected at once, so the first key replaces the old value however busy the page is.
          onClick={(e) => draft === null && e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              setDraft(null);
              const field = e.currentTarget;
              requestAnimationFrame(() => field.blur());
            }
          }}
          className="h-5 w-16 rounded border border-transparent bg-transparent px-1 text-right font-mono text-2xs tabular-nums text-ink hover:border-line-strong focus:border-line-strong focus:bg-raised"
        />
      </div>
      <input
        id={id}
        type="range"
        className="atlas-range"
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={shown}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </div>
  );
}
