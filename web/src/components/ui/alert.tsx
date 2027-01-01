import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const alertVariants = cva(
  'relative grid w-full grid-cols-[0_minmax(0,1fr)] items-start gap-y-0.5 rounded-[10px] border px-3.5 py-2.5 text-sm text-foreground has-[>svg]:grid-cols-[auto_minmax(0,1fr)] has-[>svg]:gap-x-2.5 [&>svg]:size-4 [&>svg]:translate-y-0.5',
  {
    variants: {
      variant: {
        default: 'border-border bg-muted/55 [&>svg]:text-subtle-foreground',
        info: 'border-[#2159bd]/20 bg-[#2159bd]/[0.05] dark:border-sky-400/25 dark:bg-sky-400/[0.08] [&>svg]:text-[var(--link)]',
        success:
          'border-emerald-600/20 bg-emerald-500/[0.06] dark:border-emerald-400/25 dark:bg-emerald-400/[0.08] [&>svg]:text-success',
        warning:
          'border-amber-600/25 bg-amber-500/[0.07] dark:border-amber-400/25 dark:bg-amber-400/[0.09] [&>svg]:text-warning',
        destructive:
          'border-destructive/25 bg-destructive/[0.055] dark:border-destructive/30 dark:bg-destructive/[0.10] [&>svg]:text-destructive',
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

function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        'col-start-2 grid min-w-0 justify-items-start gap-1 wrap-anywhere [&_p]:leading-relaxed',
        className,
      )}
      {...props}
    />
  );
}

export { Alert, AlertDescription };
