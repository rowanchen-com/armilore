import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useCallback, useState } from 'react';

import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { CursorPagination } from '@/components/common/table-pagination';
import { usePageSize } from '@/hooks/use-table-page';
import { TaskActions } from '@/components/tasks/task-actions';
import type { TaskSummary } from '@/lib/tasks/activity';
import { TaskDuration, TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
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
import { getCachedResponse } from '@/lib/query-cache';

type StatusFilter = keyof typeof statusLabels;
interface Page {
  path: string;
  items: TaskSummary[];
  next?: string;
}
const statuses = Object.keys(statusLabels) as StatusFilter[];

function buildTasksPage(path: string, items: TaskSummary[], pageSize: number): Page {
  // Running tasks are pinned separately from the server's history cursor.
  const finished = items.filter((item) => item.status !== 'running');
  const last = finished[pageSize - 1];
  const next =
    finished.length > pageSize && last
      ? '&before_id=' + last.id + '&before_time=' + (last.finished_at ?? 0)
      : undefined;
  return { path, items: next ? items.slice(0, -1) : items, next };
}

import { useAuth } from '@/hooks/use-auth';
import { Link } from 'react-router';
export function TasksPage() {
  const { isAdmin } = useAuth();
  const { t } = useI18n();
  const [pageSize, setPageSize] = usePageSize('tasks', 100);
  const historyPath = '/tasks?view=history&page_size=' + pageSize;
  const [page, setPage] = useState<Page | undefined>(() => {
    const cached = getCachedResponse<TaskSummary[]>(historyPath);
    return cached ? buildTasksPage(historyPath, cached, pageSize) : undefined;
  });
  const [cursors, setCursors] = useState<string[]>([]);
  const [detail, setDetail] = useState<TaskSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = usePanelCacheState('search', 'tasks', '');
  const cursor = cursors.at(-1) ?? '';
  const term = query.trim().toLowerCase();
  const path =
    historyPath +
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
      setPage(buildTasksPage(path, items, pageSize));
    },
    [path, term, t, pageSize],
  );
  const {
    loading: refreshing,
    refresh,
    loadError,
  } = usePolling(fetchTasks, {
    trackProgress: true,
    pollMs: cursor || term ? 0 : 5000,
    delayMs: term ? 250 : 0,
  });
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
            {isAdmin && (
              <Link
                className="text-sm text-muted-foreground hover:text-foreground"
                to="/logs?tab=panel&sub=task"
              >
                {t('logs.clear')}
              </Link>
            )}
            <NativeSelect
              wrapperClassName="w-fit max-w-full @min-[62rem]:hidden"
              aria-label={t('common.status')}
              value={statusFilter}
              onChange={(event) => filterStatus(event.target.value as StatusFilter)}
            >
              {statuses.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {t(statusLabels[status])}
                </NativeSelectOption>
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
            <SearchField
              label={t('tasks.searchPlaceholder')}
              value={query}
              maxLength={128}
              onChange={(value) => {
                setCursors([]);
                setQuery(value);
              }}
              className="w-[220px] max-w-full sm:w-[220px]"
            />
            <RefreshButton size="default" loading={refreshing} onClick={refresh} />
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
                filtered.map((tk) => {
                  const target =
                    tk.package && tk.target && tk.target !== tk.package
                      ? `${tk.package} · ${tk.target}`
                      : taskTarget(tk, t) || '—';
                  return (
                    <TableRow key={tk.id}>
                      <TableCell className="tabular-nums">#{tk.id}</TableCell>
                      <TableCell
                        className="max-w-[24rem] min-w-36 truncate font-medium"
                        title={target}
                      >
                        {target}
                      </TableCell>
                      <TableCell className="whitespace-nowrap" title={tk.action}>
                        {taskAction(tk.action, t)}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <StatusBadge status={tk.cancelling ? 'cancelling' : tk.status} />
                          {tk.status === 'running' && tk.progress != null && (
                            <span className="text-xs tabular-nums">{tk.progress}%</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        <TaskDuration task={tk} />
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {formatTimestamp(tk.created_at)}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1.5">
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
                  );
                })
              )}
            </TableBody>
          </Table>
          <CursorPagination
            cursors={cursors}
            setCursors={setCursors}
            next={current?.next}
            disabled={refreshing}
            pageSize={pageSize}
            onPageSizeChange={setPageSize}
          />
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
