import { formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';

export function UsageBar({ percent, label }: { percent: number; label: string }) {
  const value = Math.max(0, Math.min(100, percent));
  return (
    <div className="flex min-w-32 items-center gap-2">
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-border"
      >
        <div
          className={cn(
            'h-full rounded-full motion-safe:transition-[width]',
            value >= 90 ? 'bg-destructive' : value >= 80 ? 'bg-amber-500' : 'bg-primary',
          )}
          style={{ width: value + '%' }}
        />
      </div>
      <span className="text-right text-xs font-medium tabular-nums">{formatPercent(value, 1)}</span>
    </div>
  );
}
