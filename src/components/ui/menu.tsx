'use client';

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cn } from '@/lib/utils';
import { Popover } from './popover';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

interface DropdownMenuProps {
  trigger: (props: {
    open: boolean;
    toggle: () => void;
    ref: RefObject<HTMLButtonElement>;
  }) => ReactNode;
  items: (MenuItem | 'separator')[];
  align?: 'left' | 'right';
  width?: number;
}

export function DropdownMenu({ trigger, items, align = 'right', width = 208 }: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);

  const buttons = () =>
    Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );
  useEffect(() => {
    if (open) buttons()[0]?.focus({ preventScroll: true });
  }, [open]);

  const move = (e: KeyboardEvent) => {
    const all = buttons();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };

  return (
    <>
      {trigger({ open, toggle: () => setOpen((v) => !v), ref: anchor })}
      {open && (
        <Popover anchor={anchor} onClose={close} align={align} width={width}>
          <div ref={list} role="menu" onKeyDown={move}>
            {items.map((item, i) =>
              item === 'separator' ? (
                <div key={`sep-${i}`} role="separator" className="my-1 h-px bg-line" />
              ) : (
                <button
                  key={`${i}-${item.label}`}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={item.disabled}
                  onClick={() => {
                    close();
                    anchor.current?.focus({ preventScroll: true });
                    item.onClick();
                  }}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left text-sm outline-none',
                    'disabled:pointer-events-none disabled:opacity-40',
                    item.danger
                      ? 'text-danger hover:bg-danger/10 focus:bg-danger/10'
                      : 'text-ink-muted hover:bg-overlay hover:text-ink focus:bg-overlay focus:text-ink',
                  )}
                >
                  {item.icon && <span className="text-ink-faint">{item.icon}</span>}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.hint && (
                    <span className="font-mono text-2xs text-ink-faint">{item.hint}</span>
                  )}
                </button>
              ),
            )}
          </div>
        </Popover>
      )}
    </>
  );
}
