import { Badge } from '@/components/ui/badge';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';

export interface UpgradeTarget {
  latest: string;
  build_id: string;
  commit: string;
  sha256: string;
  size: number;
}

export interface UpgradeStatus {
  id?: string;
  target?: UpgradeTarget | null;
  state:
    | 'idle'
    | 'pending'
    | 'running'
    | 'backup'
    | 'restarting'
    | 'success'
    | 'failed'
    | 'restored';
  running: boolean;
  started_at?: number;
  finished_at?: number | null;
  message?: string;
  downloaded?: number | null;
  running_tasks?: number;
  host_supported?: boolean;
  restart_required?: boolean;
}

export function UpgradeProgress({
  job,
  connection,
}: {
  job: UpgradeStatus;
  connection: 'online' | 'reconnecting' | 'offline';
}) {
  const { t } = useI18n();
  if (job.state === 'idle') return null;
  const total = job.target?.size ?? 0;
  const received = job.downloaded;
  const transferring =
    job.state === 'running' && received != null && total > 0 && connection === 'online';
  const labels = {
    pending: 'set.updateStarted',
    running: 'set.updateRunning',
    backup: 'set.updateBackup',
    restarting: 'set.updateRestart',
    success: 'set.updateSuccess',
    failed: 'set.updateFailed',
    restored: 'set.updateRestored',
  } as const;
  const message =
    job.running && connection !== 'online'
      ? connection === 'offline'
        ? 'set.updateUnconfirmed'
        : 'set.updateReconnect'
      : transferring
        ? received >= total
          ? 'set.updateVerifying'
          : 'set.updateDownloading'
        : labels[job.state];
  return (
    <div
      role="status"
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-4 py-3"
    >
      {job.running ? (
        <>
          {connection !== 'offline' && <Spinner />}
          {t(message)}
        </>
      ) : (
        <Badge
          variant={
            job.state === 'success'
              ? 'success'
              : job.state === 'restored'
                ? 'warning'
                : 'destructive'
          }
        >
          {t(message)}
        </Badge>
      )}
      {job.target && (
        <span className="flex flex-wrap gap-x-2 text-sm">
          <span className="text-muted-foreground">{t('set.updateTarget')}</span>
          <span className="font-mono">
            v{job.target.latest} #{job.target.build_id}
          </span>
        </span>
      )}
      {job.started_at && (
        <dl className="flex w-full flex-wrap gap-x-6 gap-y-1 text-xs tabular-nums">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">{t('jobs.started')}</dt>
            <dd>{formatTimestamp(job.started_at)}</dd>
          </div>
          {job.finished_at && (
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-muted-foreground">{t('set.updateFinishedAt')}</dt>
              <dd>{formatTimestamp(job.finished_at)}</dd>
            </div>
          )}
        </dl>
      )}
      {transferring && received < total && (
        <>
          <span className="ms-auto text-xs tabular-nums">
            {formatBytes(received)} / {formatBytes(total)}
          </span>
          <ProgressBar
            aria-label={t('set.updateDownloading')}
            max={total}
            value={received}
          />
        </>
      )}
      {job.message && <p className="w-full wrap-anywhere text-muted-foreground">{job.message}</p>}
    </div>
  );
}
