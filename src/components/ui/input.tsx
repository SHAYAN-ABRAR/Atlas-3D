'use client';

import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          'h-8 w-full rounded border border-line-strong bg-raised px-2.5 text-sm text-ink transition-colors',
          'placeholder:text-ink-faint hover:bg-overlay focus:bg-raised',
          className,
        )}
        {...props}
      />
    );
  },
);
