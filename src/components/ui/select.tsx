'use client';

import { Check, ChevronsUpDown } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';
import { Popover } from './popover';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

interface SelectFieldProps<T extends string> {
  label: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (v: T) => void;
  className?: string;
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: SelectFieldProps<T>) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const anchor = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const selected = options.findIndex((o) => o.value === value);

  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const show = () => {
    setActive(Math.max(0, selected));
    setOpen(true);
  };
  const pick = (i: number) => {
    setOpen(false);
    if (options[i] && options[i].value !== value) onChange(options[i].value);
  };
  const key = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        show();
      }
      return;
    }
    const last = options.length - 1;
    if (e.key === 'ArrowDown') setActive((i) => Math.min(last, i + 1));
    else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(last);
    else if (e.key === 'Enter' || e.key === ' ') pick(active);
    else if (e.key.length === 1) {
      const hit = options.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase()));
      if (hit >= 0) setActive(hit);
    } else return;
    e.preventDefault();
  };

  return (
    <div className={cn('flex select-none items-center justify-between gap-3', className)}>
      <span id={`${id}-label`} className="shrink-0 text-xs text-ink-muted">
        {label}
      </span>
      <button
        ref={anchor}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={key}
        className="flex h-7 w-[148px] items-center justify-between gap-1 rounded border border-line-strong bg-raised pl-2 pr-1.5 text-xs text-ink transition-colors hover:bg-overlay"
      >
        <span id={`${id}-value`} className="truncate">
          {options[selected]?.label ?? value}
        </span>
        <ChevronsUpDown size={12} className="shrink-0 text-ink-faint" />
      </button>
      {open && (
        <Popover anchor={anchor} onClose={() => setOpen(false)} align="right" width={176}>
          <ul ref={list} id={`${id}-list`} role="listbox" aria-labelledby={`${id}-label`}>
            {options.map((o, i) => (
              <li
                key={o.value}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === selected}
                data-active={i === active}
                onPointerMove={() => setActive(i)}
                // Keeps focus on the button, whose key handler runs the list.
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => pick(i)}
                className={cn(
                  'flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-sm',
                  i === active ? 'bg-overlay text-ink' : 'text-ink-muted',
                )}
              >
                {o.label}
                {i === selected && <Check size={13} className="text-accent-ink" />}
              </li>
            ))}
          </ul>
        </Popover>
      )}
    </div>
  );
}
