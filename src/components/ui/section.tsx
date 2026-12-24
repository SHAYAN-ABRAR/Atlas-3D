'use client';

import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface SectionProps {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
  id?: string;
}

/** Collapsible inspector section. It opens and closes by height, so nothing below jumps. */
export function Section({ title, defaultOpen = true, children, id }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-line" id={id}>
      <h3>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex h-10 w-full select-none items-center justify-between px-4 text-left text-sm font-semibold text-ink outline-offset-[-2px] hover:bg-raised"
        >
          {title}
          <ChevronDown
            size={14}
            className={cn(
              'text-ink-faint transition-transform duration-200 ease-swift',
              !open && '-rotate-90',
            )}
          />
        </button>
      </h3>
      <div
        className={cn(
          'grid transition-[grid-template-rows] duration-200 ease-swift',
          open ? 'grid-rows-[1fr]' : 'invisible grid-rows-[0fr]',
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-3 px-4 pb-4 pt-1">{children}</div>
        </div>
      </div>
    </section>
  );
}
