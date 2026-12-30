import { useCallback, useState } from 'react';
import { ArrowsClockwise, MagnifyingGlass } from '@phosphor-icons/react';

import { TaskActions, type TaskSummary } from '@/components/tasks/task-actions';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { formatDuration } from '@/components/logs/log-utils';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import {
  matchingTaskActions,
  taskAction,
  taskTarget,
  taskStatusLabels as statusLabels,
} from '@/lib/tasks/actions';
import { formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

type StatusFilter = keyof typeof statusLabels;
interface Page {
  path: string;
  items: TaskSummary[];
  next?: string;
}
const statuses = Object.keys(statusLabels) as StatusFilter[];

export function TasksPage() {
  const { t } = useI18n();
  const [page, setPage] = useState<Page>();
  const [cursors, setCursors] = useState<string[]>([]);
  const [detail, setDetail] = useState<TaskSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const cursor = cursors.at(-1) ?? '';
  const term = query.trim().toLowerCase();
  const path =
    '/tasks?view=history' +
    (statusFilter === 'all' ? '' : '&status=' + statusFilter) +
    cursor +
    (term ? '&search=' + encodeURIComponent(term) : '');
  const fetchTasks = useCallback(
    async (read: PollFetcher) => {
      // Match the translated action before the database applies its history limit.
      let url = path;
      if (term) {
        const names = await read<string[]>('/tasks?view=actions');
        const matching = matchingTaskActions(term, t, names);
        if (matching.length) url += '&actions=' + encodeURIComponent(JSON.stringify(matching));
      }
      const items = await read<TaskSummary[]>(url);
      const finished = items.filter((item) => item.status !== 'running');
      const last = finished[99];
      const next =
        finished.length > 100 && last
          ? '&before_id=' + last.id + '&before_time=' + (last.finished_at ?? 0)
          : undefined;
      setPage({ path, items: next ? items.slice(0, -1) : items, next });
    },
    [path, term, t],
  );
  const {
    loading: refreshing,
    refresh,
    loadError,
  } = usePolling(fetchTasks, { pollMs: cursor || term ? 0 : 5000, delayMs: term ? 250 : 0 });
  const current = page?.path === path ? page : undefined;
  function filterStatus(value: StatusFilter) {
    setStatusFilter(value);
    setCursors([]);
  }

  const filtered = current?.items ?? [];

  return (
    <>
      <Card className="@container min-w-0">
        <CardHeader className="flex-wrap gap-3">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
            <CardTitle>{t('nav.tasks')}</CardTitle>
            <NativeSelect
              wrapperClassName="w-fit max-w-full @min-[62rem]:hidden"
              aria-label={t('common.status')}
              value={statusFilter}
              onChange={(event) => filterStatus(event.target.value as StatusFilter)}
            >
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {t(statusLabels[status])}
                </option>
              ))}
            </NativeSelect>
            <Tabs
              className="hidden min-w-0 max-w-full overflow-x-auto @min-[62rem]:flex"
              value={statusFilter}
              onValueChange={(value) => filterStatus(value as StatusFilter)}
            >
              <TabsList aria-label={t('common.status')}>
                {statuses.map((status) => (
                  <TabsTrigger key={status} value={status}>
                    {t(statusLabels[status])}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <div className="relative w-[200px] max-w-full">
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                maxLength={128}
                onChange={(e) => {
                  setCursors([]);
                  setQuery(e.target.value);
                }}
                aria-label={t('tasks.searchPlaceholder')}
                placeholder={t('tasks.searchPlaceholder')}
                className="pl-8"
              />
            </div>
            <Button variant="outline" size="sm" disabled={refreshing} onClick={refresh}>
              <ArrowsClockwise
                weight="regular"
                className={cn('size-3.5', refreshing && 'animate-spin')}
              />
              {t('common.refresh')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div role="alert" className="empty:hidden px-4 py-2 text-destructive">
            {loadError}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('tasks.id')}</TableHead>
                <TableHead>{t('tasks.packageTarget')}</TableHead>
                <TableHead>{t('tasks.action')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('tasks.duration')}</TableHead>
                <TableHead>{t('common.created')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                    {loadError
                      ? t('logs.taskUnknown')
                      : t(current ? 'common.empty' : 'common.loading')}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((tk) => (
                  <TableRow key={tk.id}>
                    <TableCell className="tabular-nums">#{tk.id}</TableCell>
                    <TableCell className="max-w-[24rem] min-w-36 font-medium break-all whitespace-normal">
                      {tk.package && tk.target && tk.target !== tk.package
                        ? `${tk.package} · ${tk.target}`
                        : taskTarget(tk, t) || '—'}
                    </TableCell>
                    <TableCell title={tk.action}>{taskAction(tk.action, t)}</TableCell>
                    <TableCell>
                      <StatusBadge status={tk.cancelling ? 'cancelling' : tk.status} />
                      {tk.status === 'running' && tk.progress != null && (
                        <span className="ml-2 text-xs tabular-nums">{tk.progress}%</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground tabular-nums">
                      {formatDuration(
                        tk.created_at,
                        tk.status === 'running' ? tk.server_time : tk.finished_at,
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground tabular-nums">
                      {formatTimestamp(tk.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <TaskActions
                          task={tk}
                          onChange={refresh}
                          onViewRetry={(id) => setDetail({ ...tk, id })}
                        />
                        <Button variant="outline" size="sm" onClick={() => setDetail(tk)}>
                          {t('tasks.log')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {(cursor || current?.next) && (
            <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
              <Button
                size="sm"
                variant="outline"
                disabled={!cursor || refreshing}
                onClick={() => setCursors((old) => old.slice(0, -1))}
              >
                {t('common.previousPage')}
              </Button>
              <span className="text-sm tabular-nums" aria-live="polite">
                {cursors.length + 1}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={!current?.next || refreshing}
                onClick={() => {
                  const next = current?.next;
                  if (next) setCursors((old) => [...old, next]);
                }}
              >
                {t('common.nextPage')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <TaskLogDialog
        taskId={detail?.id ?? null}
        title={
          detail
            ? [taskAction(detail.action, t), taskTarget(detail, t)].filter(Boolean).join(' · ')
            : undefined
        }
        onClose={() => setDetail(null)}
        onCompleted={refresh}
      />
    </>
  );
}
