import { ArrowsClockwise, ArrowRight, ListChecks } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { TaskLogDrawer } from '@/components/apps/task-log-drawer';
import { StatusBadge } from '@/components/status-badge';
import { TaskActions, type TaskSummary } from '@/components/task-actions';
import { Button } from '@/components/ui/button';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { apiRequest, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

function useTaskActivity(open: boolean) {
  const [running, setRunning] = useState<number | null>(null);
  const [items, setItems] = useState<TaskSummary[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let timer: number;
    let request: AbortController | undefined;

    async function poll() {
      if (document.hidden) return;
      const current = new AbortController();
      request = current;
      const options = { silent: true, signal: current.signal };
      let next = 12000;
      try {
        if (open) {
          const rows = await apiRequest<TaskSummary[]>('/tasks?view=summary', options);
          if (current.signal.aborted) return;
          const count = rows.filter((task) => task.status === 'running').length;
          setItems(rows);
          setRunning(count);
          next = count ? 2000 : 5000;
        } else {
          const count = await apiRequest<{ running: number }>('/tasks?view=count', options);
          if (current.signal.aborted) return;
          setRunning(count.running);
          next = count.running ? 4000 : 10000;
        }
        setError('');
      } catch (err) {
        if (current.signal.aborted) return;
        setError(errorMessage(err));
        setRunning(null);
        setItems(undefined);
      } finally {
        if (!current.signal.aborted) timer = window.setTimeout(poll, next);
      }
    }

    function stop() {
      window.clearTimeout(timer);
      request?.abort();
    }
    function onVisibilityChange() {
      stop();
      void poll();
    }
    void poll();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [open, revision]);

  return {
    running,
    items,
    error,
    refresh: () => setRevision((value) => value + 1),
    reset: () => setItems(undefined),
  };
}

export function TaskWindow({ nodes }: { nodes: AgentTarget[] }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<TaskSummary | null>(null);
  const { running, items, error, refresh, reset } = useTaskActivity(open);
  const title = t('nav.tasks');
  const label = running ? `${title} · ${t('tasks.running')} ${running}` : title;

  function changeOpen(value: boolean) {
    if (!value) {
      setDetail(null);
      reset();
    }
    setOpen(value);
  }

  function row(task: TaskSummary) {
    const nodeId = /^node:(\d+):/.exec(task.package)?.[1];
    const node = nodeId
      ? (nodes.find((item) => String(item.id) === nodeId)?.name ?? `#${nodeId}`)
      : t('agx.localNode');
    const name = [nodeId ? '' : task.package, task.target !== task.package ? task.target : '']
      .filter(Boolean)
      .join(' · ');
    return (
      <li key={task.id} className="space-y-2.5 py-4 first:pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium" title={name}>
              {name || task.action}
            </p>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              #{task.id} · {node}
              {name && ` · ${task.action}`}
            </p>
          </div>
          <StatusBadge className="shrink-0" status={task.cancelling ? 'cancelling' : task.status} />
        </div>
        {task.status === 'running' && task.progress != null && (
          <div className="flex items-center gap-3">
            <progress
              className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full accent-primary"
              max={100}
              value={task.progress}
              aria-label={name || task.action}
            />
            <span className="text-xs font-medium tabular-nums">{task.progress}%</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto text-xs text-muted-foreground tabular-nums">
            {formatTimestamp(task.finished_at ?? task.created_at)}
          </span>
          <TaskActions task={task} onChange={refresh} />
          <Button variant="outline" size="sm" onClick={() => setDetail(task)}>
            {t('tasks.log')}
          </Button>
        </div>
      </li>
    );
  }

  function section(heading: string, rows: TaskSummary[]) {
    return (
      <section>
        <h3 className="flex items-center gap-2 border-b pb-2.5 text-sm font-semibold">
          {heading}
          <span className="rounded-md bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">
            {rows.length}
          </span>
        </h3>
        {rows.length ? (
          <ul className="divide-y">{rows.map(row)}</ul>
        ) : (
          <p className="py-5 text-center text-sm text-muted-foreground">{t('common.empty')}</p>
        )}
      </section>
    );
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="relative"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => changeOpen(true)}
      >
        <ListChecks className="size-[19px]" />
        {!!running && (
          <span
            aria-hidden
            className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums"
          >
            {running > 99 ? '99+' : running}
          </span>
        )}
      </Button>
      <Sheet open={open} onOpenChange={changeOpen}>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader
            title={title}
            backLabel={t('apps.back')}
            onBack={() => changeOpen(false)}
            extra={
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={refresh}
                aria-label={t('common.refresh')}
                title={t('common.refresh')}
              >
                <ArrowsClockwise className="size-4" />
              </Button>
            }
          />
          <SheetBody className="space-y-6">
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : items ? (
              <>
                {section(
                  t('tasks.running'),
                  items.filter((task) => task.status === 'running'),
                )}
                {section(
                  t('dash.recentTasks'),
                  items.filter((task) => task.status !== 'running'),
                )}
              </>
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                {t('common.loading')}
              </p>
            )}
          </SheetBody>
          <SheetFooter>
            <Button
              variant="outline"
              onClick={() => {
                changeOpen(false);
                navigate('/tasks');
              }}
            >
              {t('common.viewAll')} <ArrowRight className="size-4" />
            </Button>
          </SheetFooter>
          <TaskLogDrawer
            taskId={detail?.id ?? null}
            title={detail?.action}
            onClose={() => setDetail(null)}
            onCompleted={refresh}
          />
        </SheetContent>
      </Sheet>
    </>
  );
}
