'use client';

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Tooltip, type TooltipSide } from './tooltip';

type Variant = 'primary' | 'default' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg font-semibold hover:brightness-105 active:brightness-95',
  default:
    'border border-line-strong bg-raised text-ink hover:bg-overlay active:bg-line active:border-line-strong',
  ghost: 'text-ink-muted hover:bg-overlay hover:text-ink active:bg-line',
  danger:
    'border border-line-strong text-danger hover:bg-danger/10 hover:border-danger/50 active:bg-danger/20',
};

const sizes: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-xs gap-1.5',
  md: 'h-8 px-3 text-sm gap-2',
  lg: 'h-11 px-5 text-base gap-2',
  icon: 'h-8 w-8',
  'icon-sm': 'h-7 w-7',
};

export const buttonClass = (variant: Variant = 'default', size: Size = 'md') =>
  cn(
    'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded transition-colors duration-100',
    'disabled:pointer-events-none disabled:opacity-40',
    variants[variant],
    sizes[size],
  );

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'default', size = 'md', type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonClass(variant, size), className)}
      {...props}
    />
  );
});

interface IconButtonProps extends Omit<ButtonProps, 'children'> {
  /** Says what the button does: read out by screen readers and shown on hover. */
  label: string;
  shortcut?: string;
  side?: TooltipSide;
  /** For toggles: whether it is on. */
  active?: boolean;
  children: ReactNode;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    shortcut,
    side,
    active,
    className,
    variant = 'ghost',
    size = 'icon',
    children,
    ...props
  },
  ref,
) {
  return (
    <Tooltip label={label} shortcut={shortcut} side={side}>
      <Button
        ref={ref}
        variant={variant}
        size={size}
        aria-label={label}
        aria-pressed={active}
        className={cn(active && 'bg-overlay text-accent-ink hover:text-accent-ink', className)}
        {...props}
      >
        {children}
      </Button>
    </Tooltip>
  );
});
