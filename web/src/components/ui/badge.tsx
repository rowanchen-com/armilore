import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-[6px] border px-2 py-[3px] text-[12px] leading-[1.3] font-medium whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/40 [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        default:
          'border-border-strong/80 bg-muted/75 text-foreground dark:border-white/[0.12] dark:bg-white/[0.07]',
        secondary:
          'border-border/90 bg-muted/45 text-subtle-foreground dark:border-white/[0.08] dark:bg-white/[0.04]',
        success:
          'rounded-full border-border bg-card px-2.5 text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.03)] dark:border-white/[0.1] dark:bg-white/[0.04] dark:shadow-none',
        warning:
          'rounded-full border-amber-500/35 bg-card px-2.5 text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.03)] dark:border-amber-400/30 dark:bg-white/[0.04] dark:shadow-none',
        destructive:
          'rounded-full border-destructive/30 bg-card px-2.5 text-destructive shadow-[0_1px_1px_rgba(16,18,24,0.03)] dark:border-destructive/35 dark:bg-destructive/[0.08] dark:shadow-none',
        outline: 'border-border bg-card text-subtle-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

const STATUS_DOT_COLOR: Partial<
  Record<NonNullable<VariantProps<typeof badgeVariants>['variant']>, string>
> = {
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
  destructive: 'bg-destructive',
  secondary: 'bg-muted-foreground/50',
  default: 'bg-sky-500',
  outline: 'bg-muted-foreground/50',
};

function Badge({
  className,
  variant = 'default',
  asChild = false,
  dot,
  children,
  ...props
}: React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
    /** Show a crisp 6px status indicator dot. Defaults to true on semantic status variants. */
    dot?: boolean;
  }) {
  const showDot =
    !asChild &&
    (dot ?? (variant === 'success' || variant === 'warning' || variant === 'destructive'));

  if (asChild) {
    return (
      <Slot.Root
        data-slot="badge"
        data-variant={variant}
        className={cn(badgeVariants({ variant }), className)}
        {...props}
      >
        {children}
      </Slot.Root>
    );
  }

  return (
    <span
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), showDot && 'rounded-full px-2.5', className)}
      {...props}
    >
      {showDot && (
        <span
          aria-hidden="true"
          className={cn(
            'size-[6px] shrink-0 rounded-full',
            STATUS_DOT_COLOR[variant ?? 'default'] ?? 'bg-muted-foreground/50',
          )}
        />
      )}
      {children}
    </span>
  );
}

export { Badge, badgeVariants };
