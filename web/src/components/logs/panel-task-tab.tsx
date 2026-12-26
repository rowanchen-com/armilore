import { useCallback, useState } from 'react';
import { MagnifyingGlass, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { TaskLogDrawer } from '@/components/apps/task-log-drawer';
import { LogPagination } from '@/components/logs/log-pagination';
import { StatusBadge } from '@/components/status-badge';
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
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { AutoRefreshSelect, RefreshIconButton } from './log-controls';
import { ACTION_KEYS, formatDuration, useLogLoader, type LogFetcher } from './log-utils';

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
  const [data, setData] = useState<TaskResp>({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
  });

  const fetcher = useCallback(
    async (read: LogFetcher, signal: AbortSignal) => {
      const qs = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      });
      if (status) qs.set('status', status);
      if (search.trim()) qs.set('search', search.trim());
      const res = await read<TaskResp>(`/logs/tasks?${qs.toString()}`);
      if (signal.aborted) return;
      setData(res);
      const last = Math.max(1, Math.ceil(res.total / res.page_size));
      if (res.page > last) setPage(last);
    },
    [page, pageSize, status, search],
  );

  const { loading, loadError, refresh } = useLogLoader(fetcher, {
    pollMs: autoRefreshSec > 0 ? autoRefreshSec * 1000 : 0,
    paused: clearing,
  });

  async function handleClear() {
    const ok = await confirm({
      title: t('logs.clearConfirmTitle', { name: t('logs.sub.task') }),
      description: t('logs.clearFinishedDesc'),
      confirmText: t('logs.clear'),
      destructive: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await api.delete('/logs/tasks');
      toast.success(t('logs.cleared'));
      setPage(1);
      refresh();
    } catch (err) {
      toast.error(errorMessage(err));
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
            disabled={clearing || loading || !!loadError || data.total === 0}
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
                setPage(1);
              }}
            >
              <NativeSelectOption value="">{t('logs.allStatus')}</NativeSelectOption>
              <NativeSelectOption value="success">{t('status.success')}</NativeSelectOption>
              <NativeSelectOption value="running">{t('status.running')}</NativeSelectOption>
              <NativeSelectOption value="failed">{t('status.failed')}</NativeSelectOption>
            </NativeSelect>

            <div className="relative w-[200px]">
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={t('logs.searchPlaceholder')}
                className="h-8 pl-8 text-[13px]"
              />
            </div>

            <RefreshIconButton loading={loading} onClick={refresh} />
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
              {data.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-12 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((row) => {
                  const actKey = ACTION_KEYS[row.action];
                  const actLabel = actKey ? t(actKey) : row.action;
                  const name = row.package
                    ? `${actLabel} [${row.package}]`
                    : row.target
                      ? `${actLabel} [${row.target}]`
                      : actLabel;
                  return (
                    <TableRow key={row.id}>
                      <TableCell className="font-medium text-foreground">
                        <span>{name}</span>
                        <span className="ml-2 font-mono text-xs text-muted-foreground">
                          #{row.id}
                        </span>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={row.status} />
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                        {formatDuration(row.created_at, row.finished_at)}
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
          <LogPagination
            total={data.total}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </CardContent>
      </Card>

      <TaskLogDrawer
        taskId={viewingTask?.id ?? null}
        title={viewingTask?.title}
        onClose={() => setViewingTask(null)}
        onCompleted={refresh}
      />
    </div>
  );
}
