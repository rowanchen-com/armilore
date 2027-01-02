import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, CaretLeft, CaretRight } from '@phosphor-icons/react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { useRefreshSeconds } from '@/hooks/use-refresh-preferences';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { toast } from 'sonner';
import { api, apiRequest } from '@/lib/api';
import { formatBytes, formatShortTime } from '@/lib/format';
import { DiagnosticRows } from './diagnostic-rows';
import {
  latency,
  sqlTarget,
  type SqlConnection,
  type Report,
  type Session,
  type MaintenancePlan,
} from '@/lib/databases/sql-diagnostics';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import type { SubmittedTask } from '@/lib/tasks/status';
import { TableMaintenance } from './table-maintenance';

type Props = SqlConnection & {
  database?: string;
  sessionsFor?: string;
  setBusy?: (busy: boolean) => void;
};
type View = Report['view'];
type Snapshot = { body: string; report: Report; updated: number };

export function SqlDiagnostics(props: Props) {
  const { t } = useI18n();
  const [disconnecting, setDisconnecting] = useState(false);
  const [mode, setMode] = useState<View>('sessions');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [active, setActive] = useState(false);
  const [interval, setIntervalSeconds] = useRefreshSeconds('databases.sessions');
  const [order, setOrder] = useState('max');
  const [sort, setSort] = useState('size');
  const [ascending, setAscending] = useState(false);
  const [recent, setRecent] = useState<number>();
  const jobs = useTaskJobs();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const { postgres, target } = sqlTarget(props);
  const view = props.database ? 'tables' : mode;
  const inspection =
    view === 'tables'
      ? { view, page, search, sort, ascending, database: props.database }
      : view === 'sessions'
        ? { view, page, search, active_only: active, database: props.sessionsFor }
        : view === 'statements'
          ? { view, order }
          : { view };
  const body = JSON.stringify({ target, inspection });
  const load = useCallback(
    async (_read: PollFetcher, signal: AbortSignal) => {
      const data = await apiRequest<Report>('/databases/ops/diagnostics', {
        method: 'POST',
        body,
        signal,
        silent: true,
      });
      signal.throwIfAborted();
      if (!data.rows.length && page > 0) {
        setPage(0);
        return;
      }
      setSnapshot({ body, report: data, updated: Date.now() / 1000 });
    },
    [body, page],
  );
  const { loading, loadError, refresh } = usePolling(load, {
    paused: disconnecting,
    pollMs: view === 'sessions' ? interval * 1000 : 0,
    delayMs: search ? 300 : 0,
  });
  useEffect(() => {
    if (jobs.version && !jobs.active.length) refresh();
  }, [jobs.version, jobs.active.length, refresh]);
  async function maintain(plan: MaintenancePlan) {
    const job = await api.post<SubmittedTask>('/databases/ops/maintenance', { target, plan });
    setRecent(job.task_id);
    jobs.submitted(job);
  }
  async function disconnect(row: Session) {
    setDisconnecting(true);
    props.setBusy?.(true);
    try {
      await api.post('/databases/ops/disconnect', {
        target,
        session: { id: row.id, revision: row.revision, confirmation: String(row.id) },
      });
      toast.success(t('diag.sentSignal', { id: row.id }));
    } finally {
      setSnapshot(undefined);
      refresh();
      props.setBusy?.(false);
      setDisconnecting(false);
    }
  }
  const current = snapshot?.body === body ? snapshot : undefined;
  const report = current?.report;
  const list = report?.view === 'tables' || report?.view === 'sessions' ? report : undefined;
  const logs = report?.view === 'statements' || report?.view === 'slow_log' ? report : undefined;
  const searchHint = t(view === 'tables' ? 'diag.tableSearch' : 'diag.sessionSearch');
  const error = loadError || (report?.view === 'statements' && report.error);
  return (
    <section className="min-w-0 space-y-3 text-sm" aria-busy={loading}>
      <div className="flex flex-wrap items-center gap-2">
        {view !== 'tables' && !props.sessionsFor && (
          <NativeSelect
            aria-label={t('diag.title')}
            wrapperClassName="w-auto max-w-full"
            value={view}
            onChange={(e) => {
              setMode(e.target.value as View);
              setPage(0);
              setSearch('');
            }}
          >
            <NativeSelectOption value="sessions">{t('diag.sessions')}</NativeSelectOption>
            <NativeSelectOption value="statements">{t('diag.stats')}</NativeSelectOption>
            {!postgres && (
              <NativeSelectOption value="slow_log">{t('diag.slow')}</NativeSelectOption>
            )}
          </NativeSelect>
        )}
        {(view === 'tables' || view === 'sessions') && (
          <Input
            type="search"
            maxLength={96}
            className="min-w-44 flex-1"
            aria-label={searchHint}
            placeholder={searchHint}
            value={search}
            onChange={(e) => {
              setPage(0);
              setSearch(e.target.value);
            }}
          />
        )}
        {view === 'tables' && (
          <>
            <NativeSelect
              wrapperClassName="w-auto max-w-full"
              aria-label={t('diag.sort')}
              value={sort}
              onChange={(e) => {
                setPage(0);
                setSort(e.target.value);
              }}
            >
              <NativeSelectOption value="size">{t('backups.size')}</NativeSelectOption>
              <NativeSelectOption value="name">{t('common.name')}</NativeSelectOption>
              <NativeSelectOption value="rows">{t('diag.estimated')}</NativeSelectOption>
              <NativeSelectOption value="indexes">{t('diag.indexes')}</NativeSelectOption>
              {postgres && (
                <>
                  <NativeSelectOption value="dead">{t('tableOps.dead')}</NativeSelectOption>
                  <NativeSelectOption value="dead_rate">
                    {t('tableOps.deadRate')}
                  </NativeSelectOption>
                  <NativeSelectOption value="last_vacuum">
                    {t('tableOps.lastVacuum')}
                  </NativeSelectOption>
                  <NativeSelectOption value="last_analyze">
                    {t('tableOps.lastAnalyze')}
                  </NativeSelectOption>
                </>
              )}
            </NativeSelect>
            <Button
              variant="outline"
              onClick={() => {
                setPage(0);
                setAscending(!ascending);
              }}
            >
              {ascending ? '↑ ' + t('tableOps.asc') : '↓ ' + t('tableOps.desc')}
            </Button>
            {recent != null && (
              <Button variant="outline" onClick={() => jobs.show(recent)}>
                {jobs.active.length > 0 && <Spinner className="size-4" />}
                {t('tasks.log')} #{recent}
              </Button>
            )}
          </>
        )}
        {view === 'sessions' && (
          <>
            <label className="flex items-center gap-2">
              <NativeInput
                className="accent-primary"
                type="checkbox"
                checked={active}
                onChange={(e) => {
                  setPage(0);
                  setActive(e.target.checked);
                }}
              />
              {t('diag.activeOnly')}
            </label>
            <NativeSelect
              wrapperClassName="w-auto max-w-full"
              value={interval}
              aria-label={t('common.refresh')}
              onChange={(e) => setIntervalSeconds(Number(e.target.value))}
            >
              <NativeSelectOption value={0}>{t('diag.manual')}</NativeSelectOption>
              {[5, 15, 30].map((n) => (
                <NativeSelectOption key={n} value={n}>
                  {n} s
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        )}
        {view === 'statements' && (
          <NativeSelect
            wrapperClassName="w-auto max-w-full"
            value={order}
            aria-label={t('diag.sort')}
            onChange={(e) => setOrder(e.target.value)}
          >
            <NativeSelectOption value="max">{t('diag.max')} ↓</NativeSelectOption>
            <NativeSelectOption value="mean">{t('diag.mean')} ↓</NativeSelectOption>
            <NativeSelectOption value="total">{t('diag.total')} ↓</NativeSelectOption>
            <NativeSelectOption value="calls">{t('diag.calls')} ↓</NativeSelectOption>
          </NativeSelect>
        )}
        <Button className="ml-auto" variant="outline" disabled={loading} onClick={refresh}>
          <ArrowsClockwise className="size-4" />
          {t('common.refresh')}
        </Button>
      </div>
      {current && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          {list && (
            <>
              <span>{t('common.totalCount', { total: list.total })}</span>
              {list.summary != null && (
                <span className="font-medium text-foreground">
                  {list.view === 'tables'
                    ? t('diag.space', { size: formatBytes(list.summary) })
                    : t('diag.active', { count: list.summary })}
                </span>
              )}
            </>
          )}
          {logs && (
            <>
              <span>
                {t('diag.threshold')} ·{' '}
                <strong className="font-medium text-foreground">
                  {logs.settings.enabled
                    ? latency(logs.settings.threshold_ms)
                    : t('common.disabled')}
                </strong>
              </span>
              {logs.settings.output && <span>{logs.settings.output}</span>}
            </>
          )}
          <span className="ml-auto text-xs tabular-nums">
            {t('diag.updated', { time: formatShortTime(current.updated) })}
          </span>
        </div>
      )}
      {list?.view === 'sessions' && (
        <p className="text-xs text-muted-foreground">{t('diag.visibility')}</p>
      )}
      {logs && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {logs.unavailable === 'stats'
            ? t('diag.noStats')
            : logs.unavailable === 'extension'
              ? t('diag.noExtension')
              : logs.unavailable === 'table'
                ? t('diag.noTable')
                : logs.view === 'statements'
                  ? t('diag.statsHint')
                  : logs.source === 'file'
                    ? t('diag.fileHint')
                    : t('diag.logHint')}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="break-words rounded-md border border-destructive/30 px-3 py-2 text-destructive"
        >
          {error}
        </p>
      )}
      {!report && !error && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 py-10 text-muted-foreground"
        >
          <Spinner className="size-4" />
          {t('common.loading')}
        </div>
      )}
      {report?.view === 'tables' && props.database && (
        <TableMaintenance
          key={body}
          database={props.database}
          postgres={postgres}
          rows={report.rows}
          disabled={loading || !!loadError || jobs.active.length > 0}
          submit={maintain}
        />
      )}
      {jobs.dialog}
      {report &&
        report.view !== 'tables' &&
        !logs?.unavailable &&
        (!error || report.rows.length > 0) && (
          <DiagnosticRows
            report={report}
            postgres={postgres}
            disconnect={disconnect}
            disabled={disconnecting || loading || !!loadError}
          />
        )}
      {list && list.total > list.page_size && (
        <div className="flex items-center justify-end gap-3 tabular-nums">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('common.previousPage')}
            disabled={loading || page === 0}
            onClick={() => setPage(page - 1)}
          >
            <CaretLeft className="size-4" />
          </Button>
          {page + 1} / {Math.ceil(list.total / list.page_size)}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('common.nextPage')}
            disabled={loading || (page + 1) * list.page_size >= list.total}
            onClick={() => setPage(page + 1)}
          >
            <CaretRight className="size-4" />
          </Button>
        </div>
      )}
    </section>
  );
}
