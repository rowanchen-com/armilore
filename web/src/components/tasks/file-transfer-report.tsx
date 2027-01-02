import { useMemo, useState } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import { CopyButton } from '@/components/common/copy-button';
import { RestoreTargetDialog } from '@/components/files/restore-target-dialog';
import { TransferRetry, type TransferQueued } from '@/components/files/transfer-retry';
import { useRecoveryActions } from '@/components/files/use-recovery-actions';
import type { FileVersion, TransferAction } from '@/components/files/types';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { MessageKey } from '@/lib/i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { fileTransferReport } from '@/lib/files/transfer';

const failureReasons: Record<string, MessageKey> = {
  changed: 'fs.outputChanged',
  exists: 'fs.noOverwrite',
  space: 'fs.uploadSpace',
  denied: 'fs.transferDenied',
  unsupported: 'fs.packUnsupported',
};

function Paths({ source, target }: { source: string; target: string }) {
  return (
    <div className="min-w-0 space-y-1 break-all">
      <div className="text-muted-foreground">{source}</div>
      <div className="flex min-w-0 items-start gap-2">
        <ArrowRight className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 font-mono">{target}</span>
        <CopyButton text={target} size="icon-xs" />
      </div>
    </div>
  );
}

export function FileTransferReport({
  output,
  status,
  truncated,
  action,
  destination,
  onQueued,
  onRestore,
}: {
  output: string;
  status: string;
  truncated?: boolean;
  action: TransferAction;
  destination: string;
  onQueued: TransferQueued;
  onRestore?: () => void;
}) {
  const { t } = useI18n();
  const [version, setVersion] = useState<FileVersion>();
  const recovery = useRecoveryActions(
    () => {},
    () => onRestore?.(),
    setVersion,
  );
  const {
    current,
    queued,
    done,
    failed,
    saved,
    skipped,
    published,
    preserved,
    copying,
    scan,
    verifying,
    cleanup,
    backup,
  } = useMemo(() => fileTransferReport(output), [output]);
  const running = status === 'running';
  return (
    <div className="min-w-0 space-y-3 text-sm">
      <div className="space-y-2 rounded-md border bg-muted/30 p-3 tabular-nums" role="status">
        {running && !current && (
          <p>
            {t('status.queued')} · {t('fsx.batchSelected', { count: queued })}
          </p>
        )}
        {running && current && (
          <>
            <Paths {...current} />
            {backup ? (
              <p>
                {t('fs.transferBackup')} · {formatBytes(backup.bytes)} / {formatBytes(backup.size)}
              </p>
            ) : cleanup ? (
              <p>{t('fs.transferCleanup', cleanup)}</p>
            ) : copying ? (
              <p>
                {t('fs.transferProgress', { done: copying.done, total: copying.total })} ·{' '}
                {formatBytes(copying.bytes)} / {formatBytes(copying.size)}
              </p>
            ) : verifying ? (
              <p>{t('fs.packCheck')}</p>
            ) : (
              <p>{t('fs.transferScan', { count: scan ?? 0 })}</p>
            )}
            {current.relative && (
              <p
                className="line-clamp-2 break-all font-mono text-xs text-muted-foreground"
                title={current.relative}
              >
                {current.relative}
              </p>
            )}
          </>
        )}
        {done && <p>{t('fs.transferSummary', done)}</p>}
        {!running && !done && (
          <p>{t(status === 'interrupted' ? 'fs.outputInterrupted' : 'fs.transferStopped')}</p>
        )}
        {truncated && <p className="text-xs text-muted-foreground">{t('fs.transferRecent')}</p>}
      </div>
      {!!done && !running && !truncated && (
        <TransferRetry
          rows={[...failed, ...skipped]}
          action={action}
          destination={destination}
          onQueued={onQueued}
        />
      )}
      {!!preserved.length && !running && (
        <details className="rounded-md border px-3">
          <summary className="cursor-pointer py-2">
            {t('fs.replaced')} · {preserved.length}
          </summary>
          <ul className="divide-y">
            {preserved.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2 py-2">
                <div className="min-w-0 flex-[1_1_15rem]">
                  <p className="break-all font-mono">{row.path}</p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {formatTimestamp(row.time)} · {formatBytes(row.size)} · #{row.id.slice(0, 8)}
                  </p>
                </div>
                <Button variant="outline" size="xs" onClick={() => setVersion(row)}>
                  {t('fs.recoverTo')}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <DialogPresence>
        {version && (
          <RestoreTargetDialog
            row={version}
            busy={!!recovery.progress}
            close={() => setVersion(undefined)}
            restore={(path,revision) => recovery.run('restore', [version], path,revision)}
          />
        )}
      </DialogPresence>
      {!!published.length && (
        <div className="space-y-2 rounded-md border border-amber-500/50 p-3">
          <p className="font-medium text-amber-800 dark:text-amber-300">
            {t('fs.transferPublished', { count: published.length })}
          </p>
          {published.map((item) => (
            <div key={item.source}>
              <Paths {...item} />
              <details className="mt-1 break-all text-xs text-muted-foreground">
                <summary className="cursor-pointer">{t('tasks.log')}</summary>
                {item.error}
              </details>
            </div>
          ))}
        </div>
      )}
      {!!failed.length && (
        <ul className="space-y-2">
          {failed.map((item) => (
            <li key={item.source} className="space-y-2 rounded-md border border-destructive/40 p-3">
              <Paths {...item} />
              {item.reason && Object.hasOwn(failureReasons, item.reason) ? (
                <>
                  <p className="break-all text-destructive">{t(failureReasons[item.reason])}</p>
                  <details className="break-all text-xs text-muted-foreground">
                    <summary className="cursor-pointer">{t('tasks.log')}</summary>
                    {item.error}
                  </details>
                </>
              ) : (
                <p className="break-all text-destructive">{item.error}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {[
        { items: skipped, title: t('fs.notFinished') },
        { items: saved, title: t('common.success') },
      ].map(
        ({ items, title }) =>
          items.length > 0 && (
            <details className="rounded-md border px-3" key={title}>
              <summary className="cursor-pointer py-2">
                {title} · {items.length}
              </summary>
              <ul className="divide-y">
                {items.map((item) => (
                  <li className="py-2" key={item.source}>
                    <Paths {...item} />
                  </li>
                ))}
              </ul>
            </details>
          ),
      )}
    </div>
  );
}
