import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  MagnifyingGlass,
  StopCircle,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { CopyButton } from '@/components/copy-button';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

interface TaskRow {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  output: string;
  created_at: number;
  finished_at?: number | null;
  cancellable: boolean;
  cancelling: boolean;
  retryable: boolean;
  retry_count: number;
  max_retries: number;
  retried_by: number;
}

type StatusFilter = 'all' | 'running' | 'success' | 'failed' | 'interrupted' | 'cancelled';

function formatDuration(start: number, end?: number | null): string {
  if (!end || end < start) return '—';
  const secs = end - start;
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function TasksPage() {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [detail, setDetail] = useState<TaskRow | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const fetchTasks = useCallback(
    (quiet = true) =>
      api
        .get<TaskRow[]>('/tasks', quiet)
        .then((r) => {
          const list = r || [];
          setTasks(list);
          setDetail((current) =>
            current ? list.find((row) => row.id === current.id) || current : null,
          );
        })
        .catch((e: unknown) => toast.error(errorMessage(e))),
    [],
  );

  useEffect(() => {
    void fetchTasks(true);
    const timer = window.setInterval(() => {
      if (!document.hidden) void fetchTasks(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [fetchTasks]);

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await fetchTasks(false);
    } finally {
      setRefreshing(false);
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((tk) => {
      if (statusFilter !== 'all' && tk.status !== statusFilter) return false;
      if (!q) return true;
      return `${tk.id} ${tk.package} ${tk.target} ${tk.action}`.toLowerCase().includes(q);
    });
  }, [tasks, statusFilter, query]);

  return (
    <>
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <CardTitle>{t('nav.tasks')}</CardTitle>
            <Tabs value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
              <TabsList>
                <TabsTrigger value="all">{t('tasks.all')}</TabsTrigger>
                <TabsTrigger value="running">{t('tasks.running')}</TabsTrigger>
                <TabsTrigger value="success">{t('tasks.success')}</TabsTrigger>
                <TabsTrigger value="failed">{t('tasks.failed')}</TabsTrigger>
                <TabsTrigger value="interrupted">{t('tasks.interrupted')}</TabsTrigger>
                <TabsTrigger value="cancelled">{t('status.cancelled')}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-[200px]">
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('tasks.searchPlaceholder')}
                className="pl-8"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
            >
              <ArrowsClockwise
                weight="regular"
                className={cn('size-3.5', refreshing && 'animate-spin')}
              />
              {t('common.refresh')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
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
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((tk) => (
                  <TableRow key={tk.id}>
                    <TableCell className="font-mono tabular-nums">#{tk.id}</TableCell>
                    <TableCell className="font-medium">
                      {tk.package && tk.target && tk.target !== tk.package
                        ? `${tk.package} · ${tk.target}`
                        : tk.package || tk.target || '—'}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{tk.action}</TableCell>
                    <TableCell>
                      <StatusBadge status={tk.cancelling ? 'cancelling' : tk.status} />
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {formatDuration(tk.created_at, tk.finished_at)}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {formatTimestamp(tk.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {tk.status === 'running' && tk.cancellable && (
                          <AsyncButton
                            variant="outline"
                            size="sm"
                            confirm={{
                              title: t('tkx.cancel') + ' #' + tk.id,
                              description: t('tkx.stopWarning'),
                              destructive: true,
                            }}
                            onClick={async () => {
                              try {
                                await api.post(`/tasks/${tk.id}/cancel`, {});
                                toast.success(t('tkx.cancelled'));
                                await fetchTasks(false);
                              } catch (e) {
                                toast.error(errorMessage(e));
                              }
                            }}
                          >
                            <StopCircle className="size-3.5 text-destructive" />
                            {t('tkx.cancel')}
                          </AsyncButton>
                        )}
                        {tk.retried_by > 0 && (
                          <span className="font-mono text-xs">→ #{tk.retried_by}</span>
                        )}
                        {tk.retryable && (
                          <AsyncButton
                            variant="outline"
                            size="sm"
                            onClick={async () => {
                              try {
                                await api.post(`/tasks/${tk.id}/retry`, {});
                                toast.success(t('tkx.retried'));
                                await fetchTasks(false);
                              } catch (e) {
                                toast.error(errorMessage(e));
                              }
                            }}
                          >
                            <ArrowCounterClockwise className="size-3.5" />
                            {t('tkx.retry')} ({tk.retry_count}/{tk.max_retries})
                          </AsyncButton>
                        )}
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
        </CardContent>
      </Card>

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="max-w-[720px]">
          <DialogHeader>
            <div className="flex items-center justify-between gap-3 pr-8">
              <DialogTitle>
                {t('tasks.detailTitle', {
                  id: detail?.id ?? '',
                  name: detail?.package || detail?.action || '',
                })}
              </DialogTitle>
              {detail?.output && (
                <CopyButton text={detail.output} variant="outline" size="sm" showLabel />
              )}
            </div>
          </DialogHeader>
          <pre className="max-h-[420px] overflow-auto rounded-md border border-border bg-muted/50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap tabular-nums">
            {detail?.output || t('tasks.noOutput')}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
