import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[12px] font-medium whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'bg-[var(--ar-accent-soft)] text-[var(--ar-accent)]',
        secondary:
          'bg-[var(--ar-surface-subtle)] text-[var(--ar-text-secondary)] border border-[var(--ar-border)]',
        success: 'bg-[var(--ar-ok-soft)] text-[var(--ar-ok)]',
        warning: 'bg-[var(--ar-warn-soft)] text-[var(--ar-warn)]',
        danger: 'bg-[var(--ar-danger-soft)] text-[var(--ar-danger)]',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
