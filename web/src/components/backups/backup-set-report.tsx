import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { AsyncButton } from '@/components/common/async-button';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { RetryUpload, type PendingUpload } from './retry-upload';
import { api } from '@/lib/api';

const states = ['total', 'failed', 'partial', 'running', 'pending', 'success'] as const;
type Filter = (typeof states)[number];
interface Report {
  status: string;
  counts: Record<Filter, number>;
  more: boolean;
  manual: { source_changed: boolean; changed: boolean; destination: string | null } | null;
  retry_count: number;
  retry_selection: string;
  schedule_id: number;
  revision: number;
  rows: {
    website_id: number;
    id: number;
    target: string;
    database_name: string;
    linked_profile: string | null;
    linked_database: string | null;
    status: Exclude<Filter, 'total'>;
    native_archive: { instance: number; revision: string } | null;
    record_id: number | null;
    detail: string;
    active_site: boolean;
    retryable: boolean;
    retained: boolean;
    upload: PendingUpload | null;
    remote: boolean;
    filename: string | null;
    uploading: boolean;
    retried_by: number | null;
  }[];
}
interface Props {
  sql: boolean;
  taskId: number;
  running: boolean;
  onOpen: (id: number) => void;
  onNavigate: () => void;
}
export function BackupSetReport({ sql, taskId, running, onOpen, onNavigate }: Props) {
  const { t } = useI18n();
  const [uploadBusy, setUploadBusy] = useState(false);
  const [status, select] = useState<Filter>('total');
  const [search, setSearch] = useState('');
  const [offset, page] = useState(0);
  const query = new URLSearchParams({
    status: status === 'total' ? '' : status,
    search: search.trim(),
    offset: String(offset),
  }).toString();
  const [result, setResult] = useState<{ query: string; report: Report }>();
  const load = useCallback(
    async (read: PollFetcher) => {
      const report = await read<Report>('/tasks/' + taskId + '/backup-results?' + query);
      setResult({ query, report });
    },
    [taskId, query],
  );
  const report = result?.query === query ? result.report : undefined;
  // The parent may finish in between polls. Continue until we have the final object state.
  const live = running || result?.report.status === 'running';
  const { loadError, refresh, loading } = usePolling(load, {
    pollMs: live || report?.rows.some((row) => row.uploading) ? 2400 : 0,
    delayMs: search.trim() ? 180 : 0,
  });
  const labels = {
    total: t(sql ? 'jobs.allDbs' : 'siteBatch.filter'),
    failed: t('status.failed'),
    partial: t('status.partial'),
    pending: t(live ? 'status.pending' : 'siteBatch.skipped'),
    running: t(live ? 'status.running' : sql ? 'jobs.dbUnknown' : 'siteBatch.unknown'),
    success: t('status.success'),
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {states.map((key) => (
          <Button
            key={key}
            size="sm"
            variant={status === key ? 'secondary' : 'ghost'}
            aria-pressed={status === key}
            onClick={() => {
              select(key);
              page(0);
            }}
          >
            {labels[key]} <span className="tabular-nums">{report?.counts[key] ?? '–'}</span>
          </Button>
        ))}
        <Input
          type="search"
          className="ml-auto w-48 max-w-full"
          maxLength={253}
          aria-label={t(sql ? 'jobs.findDb' : 'jobs.findDomain')}
          placeholder={t(sql ? 'jobs.findDb' : 'jobs.findDomain')}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            page(0);
          }}
        />
        <Button size="sm" variant="outline" disabled={loading} onClick={refresh}>
          {t('common.refresh')}
        </Button>
      </div>
      {loadError && (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      )}
      {report ? (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="font-medium tabular-nums text-foreground" aria-live="polite">
              {t('jobs.batchProgress', {
                processed: report.counts.success + report.counts.partial + report.counts.failed,
                total: report.counts.total,
              })}
            </span>
            {report.manual && (
              <p className="wrap-anywhere">
                {t('jobs.manual')} ·{' '}
                {report.manual.changed
                  ? t('jobs.destinationChanged')
                  : (report.manual.destination ?? t('bk.localOnly'))}
                {report.manual.source_changed && ' · ' + t('jobs.sourceChanged')}
              </p>
            )}
          </div>
          <div className="min-h-32 flex-1 divide-y overflow-y-auto rounded-md border" key={query}>
            {report.rows.length === 0 && (
              <p className="p-6 text-center text-sm text-muted-foreground">
                {report.counts.total === 0
                  ? t(sql ? 'jobs.noDbs' : 'jobs.noSites')
                  : t('common.empty')}
              </p>
            )}
            {report.rows.map((row) => (
              <div key={row.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-36 flex-1">
                  <strong className="font-medium wrap-anywhere">
                    {row.target}
                    {sql && ' / ' + (row.database_name || t('dbops.databases'))}
                  </strong>
                  {row.linked_database && (
                    <p className="mt-0.5 text-xs wrap-anywhere">
                      {t('bk.pair')} · {row.linked_profile} / {row.linked_database}
                    </p>
                  )}
                  {row.native_archive && !row.record_id && (
                    <p className="mt-1 text-xs wrap-anywhere font-mono text-muted-foreground">
                      {row.detail}
                    </p>
                  )}
                  {row.status === 'success' && row.filename ? (
                    <p className="mt-1 text-xs wrap-anywhere font-mono text-muted-foreground">
                      {row.filename}
                    </p>
                  ) : (
                    row.status !== 'success' &&
                    row.detail && (
                      <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
                        {row.detail}
                      </p>
                    )
                  )}
                </div>
                {row.uploading ? (
                  <Badge variant="secondary">{t('fs.uploading')}</Badge>
                ) : row.upload ? (
                  <RetryUpload
                    record={row.upload}
                    disabled={uploadBusy}
                    onBusy={setUploadBusy}
                    onSubmitted={({ task_id }) => onOpen(task_id)}
                  />
                ) : (
                  row.remote && (
                    <span className="text-xs text-muted-foreground">{t('jobs.uploadReady')}</span>
                  )
                )}
                {row.native_archive &&
                  !row.record_id &&
                  report.manual &&
                  !report.manual.source_changed && (
                    <Button size="xs" variant="link" asChild>
                      <Link
                        to={
                          '/databases?' +
                          new URLSearchParams({
                            instance: String(row.native_archive.instance),
                            archive: row.native_archive.revision,
                          })
                        }
                        onClick={onNavigate}
                      >
                        {t('sql.archives')}
                      </Link>
                    </Button>
                  )}
                {row.record_id &&
                  (row.retained ? (
                    <Button size="xs" variant="link" asChild>
                      <Link
                        to={
                          '/backups?record=' +
                          row.record_id +
                          (row.active_site ? '&site=' + row.website_id + '&scope=website' : '')
                        }
                        onClick={onNavigate}
                      >
                        {t('bk.history')} #{row.record_id}
                      </Link>
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {t('jobs.removedCopy')} #{row.record_id}
                    </span>
                  ))}
                {row.retryable && (
                  <span className="text-xs text-muted-foreground">{t('jobs.retrySelected')}</span>
                )}
                {row.retried_by && (
                  <Button size="xs" variant="outline" onClick={() => onOpen(row.retried_by!)}>
                    {t('tasks.log')} → #{row.retried_by}
                  </Button>
                )}
                {!live && (row.status === 'pending' || row.status === 'running') ? (
                  <Badge variant="secondary">{labels[row.status]}</Badge>
                ) : (
                  <StatusBadge status={row.status} />
                )}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(offset > 0 || report.more) && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!offset}
                  onClick={() => page(offset - 50)}
                >
                  {t('common.previousPage')}
                </Button>
                <span className="text-xs tabular-nums">{offset / 50 + 1}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!report.more}
                  onClick={() => page(offset + 50)}
                >
                  {t('common.nextPage')}
                </Button>
              </>
            )}
            {!running && report.retry_count > 0 && (
              <AsyncButton
                size="sm"
                className="ml-auto"
                disabled={!!loadError || loading}
                confirm={{
                  title: t(sql ? 'jobs.retryDbs' : 'jobs.retrySites', {
                    count: report.retry_count,
                  }),
                  description: t(sql ? 'jobs.retryDbHint' : 'jobs.retrySiteHint'),
                }}
                onClick={async () => {
                  try {
                    const retry = {
                      task_id: taskId,
                      count: report.retry_count,
                      selection: report.retry_selection,
                    };
                    if (report.schedule_id) {
                      const run = await api.post<{ id: number }>(
                        '/schedules/' + report.schedule_id + '/run',
                        { revision: report.revision, retry },
                      );
                      onOpen(run.id);
                    } else {
                      const run = await api.post<{ task_id: number }>('/backup-records/batch', {
                        mode: 'retry',
                        retry,
                      });
                      onOpen(run.task_id);
                    }
                  } catch (error) {
                    refresh();
                    throw error;
                  }
                }}
              >
                {t(sql ? 'jobs.retryDbs' : 'jobs.retrySites', { count: report.retry_count })}
              </AsyncButton>
            )}
          </div>
        </>
      ) : (
        !loadError && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      )}
    </>
  );
}
