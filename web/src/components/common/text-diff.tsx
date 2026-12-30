import { useMemo } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { computeLineDiff } from '@/lib/editor/line-diff';
import { cn } from '@/lib/utils';

export function TextDiff({ original, modified }: { original: string; modified: string }) {
  const { t } = useI18n();
  const lines = useMemo(() => computeLineDiff(original, modified), [original, modified]);
  if (lines?.length === 0)
    return (
      <div className="rounded-md border bg-muted/30 px-4 py-10 text-center text-sm text-muted-foreground">
        {t('common.noDiff')}
      </div>
    );
  return (
    <div className="min-h-0 max-h-[55dvh] overflow-auto rounded-md border bg-muted/20 font-mono text-xs leading-relaxed">
      {lines ? (
        lines.map((line, idx) => (
          <div
            key={idx}
            className={cn(
              'flex gap-2 px-3 py-0.5 whitespace-pre-wrap',
              line.kind === 'add' && 'bg-success/10 text-success',
              line.kind === 'del' && 'bg-destructive/10 text-destructive',
              line.kind === 'same' && 'text-muted-foreground',
            )}
          >
            <span aria-hidden className="w-3 shrink-0 select-none">
              {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
            </span>
            <span className="min-w-0 flex-1 break-all">{line.text || ' '}</span>
          </div>
        ))
      ) : (
        <div className="grid grid-cols-2 divide-x">
          {[original, modified].map((value, index) => (
            <div key={index} className="min-w-0">
              <div className="sticky top-0 border-b bg-muted px-3 py-1 font-sans font-medium">
                {t(index ? 'fs.after' : 'fs.before')}
              </div>
              <pre className="p-3 break-all whitespace-pre-wrap">{value}</pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
