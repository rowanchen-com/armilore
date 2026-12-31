import * as React from 'react';

import { cn } from '@/lib/utils';

function Card({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card"
      className={cn(
        'rounded-[12px] border border-border/90 bg-card text-card-foreground shadow-[0_1px_2px_rgba(16,18,24,0.025)] transition-colors dark:shadow-none',
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        'flex min-w-0 flex-wrap items-center justify-between gap-3 px-card pt-card pb-3',
        className,
      )}
      {...props}
    />
  );
}

/** Clean typographic card heading — zero decorative stripes. */
function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        'flex min-w-0 items-center gap-2 text-title font-semibold wrap-anywhere text-foreground',
        className,
      )}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('px-card pb-card', className)} {...props} />;
}

export { Card, CardHeader, CardTitle, CardContent };
