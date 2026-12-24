'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { portalRoot } from './popover';

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

interface TooltipProps {
  label: string;
  shortcut?: string;
  side?: TooltipSide;
  children: ReactNode;
  className?: string;
}

const GAP = 6;

export function Tooltip({ label, shortcut, side = 'bottom', children, className }: TooltipProps) {
  const [show, setShow] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);

  const hide = () => {
    clearTimeout(timer.current);
    setShow(false);
    setAt(null);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    if (!show || !anchor.current || !tip.current) return;
    const a = anchor.current.getBoundingClientRect();
    const t = tip.current.getBoundingClientRect();
    const left =
      side === 'left'
        ? a.left - t.width - GAP
        : side === 'right'
          ? a.right + GAP
          : a.left + a.width / 2 - t.width / 2;
    const top =
      side === 'top'
        ? a.top - t.height - GAP
        : side === 'bottom'
          ? a.bottom + GAP
          : a.top + a.height / 2 - t.height / 2;
    setAt({
      left: Math.max(4, Math.min(window.innerWidth - t.width - 4, left)),
      top: Math.max(4, Math.min(window.innerHeight - t.height - 4, top)),
    });
  }, [show, side, label]);

  return (
    <span
      ref={anchor}
      className={cn('inline-flex', className)}
      onPointerEnter={(e) => {
        // A finger has no hover; its tooltip would outstay the tap.
        if (e.pointerType === 'touch') return;
        timer.current = setTimeout(() => setShow(true), 400);
      }}
      onPointerLeave={hide}
      onPointerDown={hide}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) setShow(true);
      }}
      onBlur={hide}
    >
      {children}
      {show &&
        createPortal(
          <span
            ref={tip}
            role="tooltip"
            style={at ?? { left: 0, top: 0, visibility: 'hidden' }}
            className="pointer-events-none fixed z-[99] flex items-center gap-2 whitespace-nowrap rounded bg-ink px-2 py-1 text-2xs font-medium text-bg"
          >
            {label}
            {shortcut && <kbd className="font-mono opacity-70">{shortcut}</kbd>}
          </span>,
          portalRoot(),
        )}
    </span>
  );
}
