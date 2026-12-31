import { useCallback, useState } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/common/status-badge';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from '@/components/ui/table';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { taskAction, taskStatusLabels } from '@/lib/tasks/actions';
import { TaskLogView } from '@/components/tasks/task-log-dialog';
import { formatDuration } from '@/components/logs/log-utils';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { NotificationResult } from '@/components/notifications/delivery-result';
import type { Delivery } from '@/lib/notifications';
import { formatTimestamp } from '@/lib/format';
import type { JobAction, ScheduleItem } from '@/lib/schedules/jobs';

interface Execution {
  id: number;
  target: string;
  manual: boolean;
  action: JobAction | 'website.backup' | 'database.backup';
  status: string;
  created_at: number;
  finished_at: number | null;
  notification: Delivery | null;
}

interface History {
  items: Execution[];
  server_time: number;
  more: boolean;
}

export function ScheduleHistory({
  job,
  errorsOnly = false,
  onClose,
}: {
  job: ScheduleItem;
  errorsOnly?: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [log, setLog] = useState<Execution>();
  const [cursors, setCursors] = useState<number[]>([]);
  const [status, setStatus] = useState('');
  const [trigger, setTrigger] = useState('');
  const [failedNotices, filterNotices] = useState(errorsOnly);
  const [page, setPage] = useState<History & { url: string }>();
  const params = new URLSearchParams({ status, trigger });
  if (failedNotices) params.set('notification_errors', 'true');
  const before = cursors.at(-1);
  if (before) params.set('before', String(before));
  const url = '/schedules/' + job.id + '/history?' + params;
  const data = page?.url === url ? page : undefined;
  const load = useCallback(
    async (read: PollFetcher) => {
      const rows = await read<History>(url);
      setPage({ ...rows, url });
    },
    [url],
  );
  const pendingNotices = data?.items.some(
    (item) => item.notification?.state === 'queued' || item.notification?.state === 'sending',
  );
  const { loading, loadError, refresh } = usePolling(load, {
    delayMs: 0,
    pollMs: before && !pendingNotices ? 0 : 5000,
    paused: !!log,
  });
  const last = data?.items.at(-1);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent drawer scrollable={false} aria-describedby={undefined} className="max-w-5xl">
        {log ? (
          <TaskLogView
            taskId={log.id}
            title={log.target}
            onBack={() => {
              setLog(undefined);
              refresh();
            }}
            onNavigate={onClose}
            onClose={onClose}
            onCompleted={refresh}
          />
        ) : (
          <>
            <div className="shrink-0 border-b border-border/80 px-5 py-4 pr-14 sm:px-6">
              <DialogTitle className="text-base font-semibold">{t('jobs.history')}</DialogTitle>
              <DialogDescription className="mt-1 break-all text-xs text-muted-foreground">
                {job.name} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
              </DialogDescription>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  aria-label={t('common.status')}
                  wrapperClassName="w-fit"
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value);
                    setCursors([]);
                  }}
                >
                  {Object.entries(taskStatusLabels).map(([key, label]) => (
                    <NativeSelectOption key={key} value={key === 'all' ? '' : key}>
                      {key === 'all' ? t('common.status') + ' · ' + t(label) : t(label)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <NativeSelect
                  aria-label={t('jobs.trigger')}
                  wrapperClassName="w-fit"
                  value={trigger}
                  onChange={(e) => {
                    setTrigger(e.target.value);
                    setCursors([]);
                  }}
                >
                  <NativeSelectOption value="">
                    {t('jobs.trigger')} · {t('tasks.all')}
                  </NativeSelectOption>
                  <NativeSelectOption value="timer">{t('jobs.timer')}</NativeSelectOption>
                  <NativeSelectOption value="manual">{t('jobs.manual')}</NativeSelectOption>
                </NativeSelect>
                <Button
                  type="button"
                  variant={failedNotices ? 'default' : 'outline'}
                  size="sm"
                  aria-pressed={failedNotices}
                  onClick={() => {
                    filterNotices(!failedNotices);
                    setCursors([]);
                  }}
                >
                  {t('notice.delivery_failed')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={refresh}
                  disabled={loading}
                >
                  <ArrowsClockwise />
                  {t('common.refresh')}
                </Button>
              </div>
              {loadError && (
                <p role="alert" className="text-sm text-destructive">
                  {loadError}
                </p>
              )}
              <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border/80">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('tasks.id')}</TableHead>
                      <TableHead>{t('tasks.action')}</TableHead>
                      <TableHead>{t('jobs.trigger')}</TableHead>
                      <TableHead>{t('jobs.started')}</TableHead>
                      <TableHead>{t('tasks.duration')}</TableHead>
                      <TableHead>{t('common.status')}</TableHead>
                      <TableHead>{t('notice.label')}</TableHead>
                      <TableHead className="text-right">{t('common.actions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.items.length && !loadError && (
                      <TableRow>
                        <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                          {t(data ? 'common.empty' : 'common.loading')}
                        </TableCell>
                      </TableRow>
                    )}
                    {data?.items.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="tabular-nums">#{row.id}</TableCell>
                        <TableCell>
                          {row.action === 'website.backup' || row.action === 'database.backup'
                            ? taskAction(row.action, t)
                            : t(`jobs.${row.action}`)}
                        </TableCell>
                        <TableCell>{t(row.manual ? 'jobs.manual' : 'jobs.timer')}</TableCell>
                        <TableCell className="tabular-nums">
                          {formatTimestamp(row.created_at)}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {formatDuration(
                            row.created_at,
                            row.status === 'running' ? data.server_time : row.finished_at,
                          )}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={row.status} />
                        </TableCell>
                        <TableCell>
                          {row.notification ? (
                            <NotificationResult delivery={row.notification} refresh={refresh} />
                          ) : (
                            '—'
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button size="sm" variant="outline" onClick={() => setLog(row)}>
                            {t('tasks.log')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border/80 bg-muted/20 px-5 py-3 sm:px-6">
              <Button
                size="sm"
                variant="outline"
                disabled={!before || loading}
                onClick={() => setCursors((c) => c.slice(0, -1))}
              >
                {t('common.previousPage')}
              </Button>
              <span className="px-1 text-sm tabular-nums">{cursors.length + 1}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={!data?.more || !last || loading}
                onClick={() => last && setCursors((c) => [...c, last.id])}
              >
                {t('common.nextPage')}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
