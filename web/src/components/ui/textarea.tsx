import * as React from 'react';

import { cn } from '@/lib/utils';

function Textarea({ className, id, ...props }: React.ComponentProps<'textarea'>) {
  const fallbackId = React.useId();
  return (
    <textarea
      id={id ?? fallbackId}
      data-slot="textarea"
      data-autofocus={props.autoFocus || undefined}
      className={cn(
        'flex min-h-[88px] w-full rounded-[7px] border border-input bg-card px-3 py-2 text-sm text-foreground transition-[color,border-color,box-shadow] outline-none placeholder:text-muted-foreground hover:border-border-strong focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
