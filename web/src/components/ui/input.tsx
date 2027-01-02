import * as React from 'react';

import { cn } from '@/lib/utils';

function Input({ className, type, id, ...props }: React.ComponentProps<'input'>) {
  const fallbackId = React.useId();
  return (
    <input
      id={id ?? fallbackId}
      type={type}
      data-slot="input"
      data-autofocus={props.autoFocus || undefined}
      className={cn(
        'h-control w-full min-w-0 rounded-[7px] border border-input bg-card px-3 text-sm text-foreground transition-[color,border-color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground hover:border-border-strong disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/25',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
