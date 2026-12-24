'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

const EDGE = 8;

/** In fullscreen only the fullscreen element's own children are visible. */
export const portalRoot = () => document.fullscreenElement ?? document.body;

interface PopoverProps {
  anchor: RefObject<HTMLElement>;
  onClose: () => void;
  children: ReactNode;
  align?: 'left' | 'right';
  /** Pixels, or the anchor's own width. */
  width?: number | 'anchor';
  className?: string;
}

/**
 * A small surface next to its trigger. It lives at the end of the page, so
 * scrolling panels never clip it, and flips up when there is no room below.
 */
export function Popover({
  anchor,
  onClose,
  children,
  align = 'left',
  width = 208,
  className,
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{
    left: number;
    top: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = ref.current;
      if (!a || !el) return;
      const w = Math.min(width === 'anchor' ? a.width : width, window.innerWidth - EDGE * 2);
      const below = window.innerHeight - a.bottom - EDGE - 4;
      const above = a.top - EDGE - 4;
      const wanted = el.scrollHeight + 2;
      const up = wanted > below && above > below;
      const maxHeight = Math.min(up ? above : below, 420);
      const h = Math.min(wanted, maxHeight);
      const left = align === 'right' ? a.right - w : a.left;
      setBox({
        left: Math.max(EDGE, Math.min(window.innerWidth - w - EDGE, left)),
        top: up ? a.top - h - 4 : a.bottom + 4,
        width: w,
        maxHeight,
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, align, width, children]);

  useEffect(() => {
    const outside = (e: Event) => {
      const at = e.target as Node;
      if (!ref.current?.contains(at) && !anchor.current?.contains(at)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      // Escape closes this, not the dialog underneath it.
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        anchor.current?.focus({ preventScroll: true });
      }
      close.current();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('wheel', outside, { capture: true, passive: true });
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('wheel', outside, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={ref}
      style={box ?? { left: 0, top: 0, visibility: 'hidden' }}
      className={cn(
        'fixed z-[95] overflow-y-auto rounded-lg bg-surface p-1 text-ink shadow-float',
        className,
      )}
    >
      {children}
    </div>,
    portalRoot(),
  );
}
