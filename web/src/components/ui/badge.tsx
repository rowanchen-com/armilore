import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-[6px] border px-2 py-0.5 align-middle text-xs leading-[1.35] font-medium whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/40 [&>svg]:pointer-events-none [&>svg]:size-3.5 [&>svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'border-border-strong/80 bg-muted/75 text-foreground dark:border-white/[0.12] dark:bg-white/[0.07]',
        secondary:
          'border-border/80 bg-muted/65 text-subtle-foreground dark:border-white/[0.09] dark:bg-white/[0.06]',
        info: 'border-[#2159bd]/20 bg-[#2159bd]/[0.08] text-[var(--link)] dark:border-sky-400/25 dark:bg-sky-400/[0.12] dark:text-sky-300',
        success:
          'border-emerald-600/20 bg-emerald-500/[0.10] text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/[0.12] dark:text-emerald-300',
        warning:
          'border-amber-600/25 bg-amber-500/[0.11] text-amber-800 dark:border-amber-400/25 dark:bg-amber-400/[0.12] dark:text-amber-300',
        destructive:
          'border-destructive/20 bg-destructive/[0.09] text-destructive dark:border-destructive/30 dark:bg-destructive/[0.16]',
        outline: 'border-border bg-transparent text-subtle-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function Badge({
  className,
  variant = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'span';

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge };
