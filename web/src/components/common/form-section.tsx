import type { ReactNode } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export function FormSection({
  title,
  description,
  extra,
  tone = 'subtle',
  className,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  extra?: ReactNode;
  tone?: 'subtle' | 'card';
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section
      className={cn(
        'min-w-0 space-y-4 rounded-lg border border-border/80 p-4',
        tone === 'card' ? 'bg-card' : 'bg-muted/20',
        className,
      )}
    >
      {(title || description || extra) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="min-w-0 space-y-0.5">
            {title && <h3 className="text-sm font-semibold text-foreground">{title}</h3>}
            {description && (
              <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
            )}
          </div>
          {extra && <div className="flex shrink-0 items-center gap-2">{extra}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function CollapsibleSection({
  title,
  summary,
  open,
  onToggle,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  summary?: ReactNode;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <details
      data-slot="collapsible-section"
      open={open}
      onToggle={onToggle ? (event) => onToggle(event.currentTarget.open) : undefined}
      className={cn(
        'group/section min-w-0 overflow-hidden rounded-lg border border-border/80 bg-card',
        className,
      )}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold text-foreground select-none transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <CaretRight
          weight="bold"
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open/section:rotate-90 motion-reduce:transition-none"
        />
        <span className="min-w-0 truncate">{title}</span>
        {summary && (
          <span className="ml-auto min-w-0 truncate text-xs font-normal text-muted-foreground group-open/section:hidden">
            {summary}
          </span>
        )}
      </summary>
      <div className={cn('min-w-0 space-y-4 border-t border-border/70 p-4', bodyClassName)}>
        {children}
      </div>
    </details>
  );
}

export function FormField({
  label,
  htmlFor,
  required,
  extra,
  hint,
  error,
  errorId,
  className,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  required?: boolean;
  extra?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  errorId?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('min-w-0 space-y-1.5', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={htmlFor}>
          {required && (
            <span className="text-destructive" aria-hidden="true">
              *
            </span>
          )}
          {label}
        </Label>
        {extra}
      </div>
      {children}
      {error ? (
        <p id={errorId} role="alert" className="text-xs leading-relaxed text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
