import { X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';
import type { useOperations } from './use-operations';

export function OperationStatus({ operations }: { operations: ReturnType<typeof useOperations> }) {
  const { t } = useI18n();
  const { progress, report } = operations;
  if (progress) {
    const { kind, name, position, count, size, bytes } = progress;
    const transfer = kind !== 'remove';
    return (
      <div
        role="status"
        className="flex min-w-0 shrink-0 items-center gap-2 border-t bg-muted/40 px-3 py-2 text-xs"
      >
        <div className="grid min-w-0 flex-1 gap-1.5">
          <div className="flex flex-wrap justify-between gap-x-2 tabular-nums">
            <span className="min-w-0 truncate" title={name}>
              {t(
                kind === 'upload'
                  ? 'fs.upload'
                  : kind === 'download'
                    ? 'fs.download'
                    : 'common.delete',
              )}{' '}
              · {position}/{count} · <bdi>{name}</bdi>
            </span>
            {transfer && (
              <span>
                {formatBytes(bytes)} / {formatBytes(size)}
              </span>
            )}
          </div>
          <ProgressBar
            value={transfer ? (size ? bytes / size : undefined) : position - 1}
            max={transfer ? 1 : count}
            aria-label={name}
          />
        </div>
        {transfer && (
          <Button size="xs" variant="outline" onClick={operations.cancel}>
            {t('common.cancel')}
          </Button>
        )}
      </div>
    );
  }
  if (!report) return null;
  return (
    <div
      role="alert"
      className="max-h-[22dvh] shrink-0 overflow-auto border-t bg-muted/30 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto">
          {report.cancelled && t('status.cancelled') + ' · '}
          {t('sysx.batchResult', { processed: report.done, failed: report.errors.length })}
        </span>
        <Button variant="outline" size="xs" disabled={!operations.retry} onClick={operations.retry}>
          {t('fs.retryUnfinished')}
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('common.close')}
          onClick={operations.dismiss}
        >
          <X />
        </Button>
      </div>
      <ul className="space-y-1 text-destructive select-text">
        {report.errors.map(({ path, error }, i) => (
          <li className="break-words [overflow-wrap:anywhere]" key={i}>
            <bdi className="font-mono">{path}</bdi> · {error}
          </li>
        ))}
      </ul>
    </div>
  );
}
