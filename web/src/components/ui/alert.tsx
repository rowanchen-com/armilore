import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/** Inline callout with a crisp 3px architectural accent rail and high-contrast foreground text. */
const alertVariants = cva(
  'relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-[8px] border px-3.5 py-2.5 text-sm has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2.5 [&>svg]:size-4 [&>svg]:translate-y-0.5',
  {
    variants: {
      variant: {
        default: 'border-border bg-card text-card-foreground [&>svg]:text-subtle-foreground',
        info: 'border-border border-l-[3px] border-l-foreground/75 bg-muted/35 text-foreground [&>svg]:text-foreground',
        success:
          'border-emerald-600/25 border-l-[3px] border-l-emerald-600 bg-card text-foreground dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-500/[0.06] [&>svg]:text-emerald-600 dark:[&>svg]:text-emerald-400',
        warning:
          'border-amber-600/25 border-l-[3px] border-l-amber-500 bg-card text-foreground dark:border-amber-500/25 dark:border-l-amber-400 dark:bg-amber-500/[0.06] [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400',
        destructive:
          'border-destructive/30 border-l-[3px] border-l-destructive bg-card text-destructive dark:border-destructive/35 dark:bg-destructive/[0.07] [&>svg]:text-destructive',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-title"
      className={cn('col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight', className)}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn('col-start-2 grid justify-items-start gap-1 [&_p]:leading-relaxed', className)}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription };
