import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[var(--ar-radius-sm)] font-medium transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ar-accent-ring)] disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default:
          'bg-[var(--ar-accent)] text-[var(--ar-accent-fg)] hover:bg-[var(--ar-accent-hover)] shadow-xs',
        secondary:
          'bg-[var(--ar-surface-subtle)] text-[var(--ar-text)] border border-[var(--ar-border)] hover:bg-[var(--ar-surface-hover)]',
        outline:
          'bg-[var(--ar-surface)] text-[var(--ar-text)] border border-[var(--ar-border)] hover:bg-[var(--ar-surface-hover)]',
        ghost:
          'text-[var(--ar-text-secondary)] hover:bg-[var(--ar-surface-hover)] hover:text-[var(--ar-text)]',
        destructive:
          'bg-[var(--ar-danger)] text-white hover:opacity-90 shadow-xs',
      },
      size: {
        default: 'h-[var(--ar-ctrl-h)] px-3.5 text-[var(--ar-fs-sm)]',
        sm: 'h-[32px] px-2.5 text-[var(--ar-fs-xs)]',
        lg: 'h-[42px] px-5 text-[var(--ar-fs-body)]',
        icon: 'h-[var(--ar-ctrl-h)] w-[var(--ar-ctrl-h)] p-0',
        'icon-sm': 'h-[32px] w-[32px] p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';
