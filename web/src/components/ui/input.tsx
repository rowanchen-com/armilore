import * as React from 'react';
import { cn } from './utils';

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type, ...props }, ref) => (
  <input
    ref={ref}
    type={type}
    className={cn(
      'flex h-[var(--ar-ctrl-h)] w-full rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 text-[var(--ar-fs-sm)] text-[var(--ar-text)] placeholder:text-[var(--ar-text-muted)] transition-colors focus:border-[var(--ar-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ar-accent-ring)] disabled:cursor-not-allowed disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'flex min-h-[88px] w-full rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 py-2 text-[var(--ar-fs-sm)] text-[var(--ar-text)] placeholder:text-[var(--ar-text-muted)] transition-colors focus:border-[var(--ar-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ar-accent-ring)] disabled:cursor-not-allowed disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';
