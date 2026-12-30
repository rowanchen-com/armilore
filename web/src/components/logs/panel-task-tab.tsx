import { useCallback, useState } from 'react';
import { MagnifyingGlass, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { TablePagination } from '@/components/common/table-pagination';
import { StatusBadge } from '@/components/common/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { AutoRefreshSelect } from './log-controls';
import { RefreshButton } from '@/components/common/refresh-button';
import { taskAction, taskTarget, taskStatusLabels, matchingTaskActions } from '@/lib/tasks/actions';
import { formatDuration } from './log-utils';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

interface TaskRow {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  created_at: number;
  finished_at: number | null;
}

interface TaskResp {
  through: number;
  finished: number;
  server_time: number;
  items: TaskRow[];
  total: number;
  page: number;
  page_size: number;
}

export function PanelTaskLogsTab({
  autoRefreshSec,
  onAutoRefreshChange,
}: {
  autoRefreshSec: number;
  onAutoRefreshChange: (sec: number) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();

  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [clearing, setClearing] = useState(false);
  const [viewingTask, setViewingTask] = useState<{ id: number; title: string } | null>(null);
  const [response, setResponse] = useState<{ key: string; query: string; data: TaskResp }>();
  const term = search.trim();
  const [boundary, setBoundary] = useState<number>();
  const key = JSON.stringify([status, term, page, pageSize, boundary]);
  const data = response?.key === key ? response.data : undefined;
  const fetcher = useCallback(
    async (read: PollFetcher) => {
      const query = new URLSearchParams({ status, search: term });
      if (boundary !== undefined) query.set('through', String(boundary));
      if (term) {
        const matches = matchingTaskActions(term, t, await read<string[]>('/tasks?view=actions'));
        if (matches.length) query.set('actions', JSON.stringify(matches));
      }
      const result = await read<TaskResp>(
        '/logs/tasks?' + query.toString() + '&page=' + page + '&page_size=' + pageSize,
      );
      setResponse({ key, query: query.toString(), data: result });
      const last = Math.max(1, Math.ceil(result.total / result.page_size));
      if (page > last) setPage(last);
    },
    [key, status, term, t, page, pageSize, boundary],
  );
  const { loading, loadError, refresh } = usePolling(fetcher, {
    pollMs: autoRefreshSec * 1000,
    paused: clearing || viewingTask !== null,
  });

  function resetPage() {
    setBoundary(undefined);
    setPage(1);
  }

  async function handleClear() {
    if (!data?.finished || !response || response.key !== key) return;
    const selection = new URLSearchParams(response.query);
    selection.set('through', String(data.through));
    selection.set('expected_count', String(data.finished));
    const ok = await confirm({
      title: t('logs.clearConfirmTitle', { name: t('logs.sub.task') }),
      description: t('logs.clearFinishedDesc', { count: data.finished }),
      confirmText: t('logs.clear'),
      destructive: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await api.delete('/logs/tasks?' + selection.toString());
      toast.success(t('logs.cleared'));
      resetPage();
      refresh();
    } catch (err) {
      toast.error(
        err instanceof ApiRequestError && err.status === 409
          ? t('logs.selectionChanged')
          : errorMessage(err),
      );
      refresh();
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="space-y-3">
      {loadError && (
        <Alert variant="warning">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border px-4 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={clearing || loading || !!loadError || !data?.finished}
            onClick={() => void handleClear()}
          >
            <Trash className="size-3.5" />
            {t('logs.clear')}
          </Button>

          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              aria-label={t('common.status')}
              value={status}
              wrapperClassName="w-[116px]"
              onChange={(e) => {
                setStatus(e.target.value);
                resetPage();
              }}
            >
              {Object.entries(taskStatusLabels).map(([value, label]) => (
                <NativeSelectOption key={value} value={value === 'all' ? '' : value}>
                  {t(label)}
                </NativeSelectOption>
              ))}
            </NativeSelect>

            <div className="relative w-full sm:w-60">
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  resetPage();
                }}
                aria-label={t('tasks.searchPlaceholder')}
                placeholder={t('tasks.searchPlaceholder')}
                className="h-8 pl-8 text-sm"
              />
            </div>

            <RefreshButton
              loading={loading}
              onClick={() => {
                resetPage();
                refresh();
              }}
            />
            <AutoRefreshSelect value={autoRefreshSec} onChange={onAutoRefreshChange} />
          </div>
        </div>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('logs.taskName')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('logs.duration')}</TableHead>
                <TableHead>{t('tasks.log')}</TableHead>
                <TableHead className="text-right">{t('logs.time')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data?.items.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-12 text-center text-muted-foreground">
                    {!data && !loadError ? t('common.loading') : t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((row) => {
                  const actLabel = taskAction(row.action, t);
                  const target = [
                    ...new Set([row.package, taskTarget(row, t)].filter(Boolean)),
                  ].join(' · ');
                  const name = target ? actLabel + ' [' + target + ']' : actLabel;
                  return (
                    <TableRow key={row.id}>
                      <TableCell className="font-medium text-foreground">
                        <span className="whitespace-normal wrap-anywhere">{name}</span>
                        <span className="ml-2 font-mono text-xs text-muted-foreground">
                          #{row.id}
                        </span>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={row.status} />
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                        {formatDuration(
                          row.created_at,
                          row.status === 'running' ? data.server_time : row.finished_at,
                        )}
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setViewingTask({ id: row.id, title: name })}
                        >
                          {t('logs.viewDetail')}
                        </Button>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                        {formatTimestamp(row.created_at)}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
          {data && (
            <TablePagination
              total={data.total}
              page={page}
              pageSize={pageSize}
              onPageChange={(next) => {
                if (next === 1) resetPage();
                else {
                  setBoundary(data.through);
                  setPage(next);
                }
              }}
              onPageSizeChange={setPageSize}
            />
          )}
        </CardContent>
      </Card>

      <TaskLogDialog
        taskId={viewingTask?.id ?? null}
        title={viewingTask?.title}
        onClose={() => setViewingTask(null)}
        onCompleted={refresh}
      />
    </div>
  );
}
