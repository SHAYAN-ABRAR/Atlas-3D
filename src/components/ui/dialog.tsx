'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { IconButton } from './button';
import { portalRoot } from './popover';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
}

/** Modal surface: centred on a desktop, a sheet from the bottom on a phone. */
export function Dialog({ open, onClose, title, children, className }: DialogProps) {
  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <DialogSurface onClose={onClose} title={title} className={className}>
      {children}
    </DialogSurface>,
    portalRoot(),
  );
}

function DialogSurface({ onClose, title, children, className }: Omit<DialogProps, 'open'>) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const panel = ref.current;
    if (panel && !panel.contains(document.activeElement))
      (panel.querySelector<HTMLElement>('[data-autofocus]') ?? panel).focus({
        preventScroll: true,
      });
    return () => before?.focus?.({ preventScroll: true });
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close.current();
      }
      if (e.key !== 'Tab' || !ref.current) return;
      // Tabbing past either end comes round to the other.
      const stops = Array.from(
        ref.current.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), textarea, [tabindex="0"]',
        ),
      ).filter((el) => el.offsetParent !== null);
      const [first, last] = [stops[0], stops[stops.length - 1]];
      const here = document.activeElement;
      if (e.shiftKey && (here === first || here === ref.current)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && here === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  return (
    <div
      className="fixed inset-0 z-[90] flex items-end justify-center bg-black/55 sm:items-center sm:p-6"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={cn(
          'flex max-h-[92dvh] w-full flex-col rounded-t-xl bg-surface text-ink shadow-float outline-none sm:max-h-full sm:max-w-md sm:rounded-xl',
          className,
        )}
      >
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-4 pr-2">
          <h2 className="text-base font-semibold">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
