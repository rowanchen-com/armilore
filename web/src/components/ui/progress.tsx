import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

type ProgressTone = 'primary' | 'success' | 'warning' | 'destructive';

const toneClasses: Record<ProgressTone, string> = {
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
};

export interface ProgressBarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  value?: number | null;
  max?: number;
  tone?: ProgressTone;
}

export function ProgressBar({
  value,
  max = 100,
  tone = 'primary',
  className,
  ...props
}: ProgressBarProps) {
  const determinate = value != null && Number.isFinite(value);
  const safeMax = max > 0 ? max : 100;
  const pct = determinate ? Math.min(100, Math.max(0, (value / safeMax) * 100)) : 0;

  return (
    <div
      data-slot="progress-bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={determinate ? Math.min(safeMax, Math.max(0, value)) : undefined}
      className={cn(
        'relative h-1.5 w-full overflow-hidden rounded-full bg-muted',
        className,
      )}
      {...props}
    >
      {determinate ? (
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300 ease-out',
            toneClasses[tone],
          )}
          style={{ width: `${pct}%` }}
        />
      ) : (
        <div
          className={cn(
            'animate-progress-indeterminate absolute inset-y-0 w-2/5 rounded-full',
            toneClasses[tone],
          )}
        />
      )}
    </div>
  );
}
