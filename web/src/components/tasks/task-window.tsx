import { ArrowsClockwise, ArrowRight, ListChecks } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { taskAction, taskTarget } from '@/lib/tasks/actions';
import { TaskLogView } from '@/components/tasks/task-log-dialog';
import { StatusBadge } from '@/components/common/status-badge';
import { TaskActions, type TaskSummary } from '@/components/tasks/task-actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ProgressBar } from '@/components/ui/progress';
import { useI18n } from '@/hooks/use-i18n';
import { agentPath, type AgentTarget } from '@/lib/agent-target';
import { apiRequest, errorMessage } from '@/lib/api';
import { formatDuration } from '@/components/logs/log-utils';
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

export function TaskWindow({ nodes, selected }: { nodes: AgentTarget[]; selected?: AgentTarget }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<TaskSummary | null>(null);
  const { running, items, error, refresh, reset } = useTaskActivity(open);
  const title = t(selected ? 'agx.controllerTasks' : 'nav.tasks');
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
    const action = taskAction(task.action, t);
    const name = taskTarget(task, t);
    return (
      <li
        key={task.id}
        className="grid min-w-0 items-center gap-2.5 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium" title={name}>
              {action} · {name}
            </p>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              #{task.id} · {node}
              {!nodeId && task.package && !name.startsWith(task.package) && ` · ${task.package}`}
            </p>
          </div>
          <StatusBadge className="shrink-0" status={task.cancelling ? 'cancelling' : task.status} />
        </div>
        {task.status === 'running' && task.progress != null && (
          <div className="flex items-center gap-3 sm:col-span-2 sm:row-start-2">
            <ProgressBar
              className="min-w-0 flex-1"
              max={100}
              value={task.progress}
              aria-label={`${action} · ${name}`}
            />
            <span className="text-xs font-medium tabular-nums">{task.progress}%</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <span className="mr-auto text-xs text-muted-foreground tabular-nums">
            {formatTimestamp(task.finished_at ?? task.created_at)} ·{' '}
            {formatDuration(
              task.created_at,
              task.status === 'running' ? task.server_time : task.finished_at,
            )}
          </span>
          <TaskActions
            task={task}
            onNavigate={() => changeOpen(false)}
            onChange={refresh}
            onViewRetry={(id) => setDetail({ ...task, id })}
          />
          <Button variant="outline" size="sm" onClick={() => setDetail(task)}>
            {t('tasks.log')}
          </Button>
        </div>
      </li>
    );
  }

  function section(heading: string, rows: TaskSummary[]) {
    if (!rows.length) return null;
    return (
      <section>
        <h3 className="flex items-center gap-2 border-b pb-2.5 text-sm font-semibold">
          {heading}
          <span className="rounded-md bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">
            {rows.length}
          </span>
        </h3>
        <ul className="divide-y">{rows.map(row)}</ul>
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
            className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-xs leading-4 font-semibold text-primary-foreground tabular-nums"
          >
            {running > 99 ? '99+' : running}
          </span>
        )}
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          drawer
          scrollable={false}
          aria-describedby={undefined}
          className={detail ? 'max-w-4xl' : 'max-w-3xl'}
        >
          {detail ? (
            <TaskLogView
              taskId={detail.id}
              title={[taskAction(detail.action, t), taskTarget(detail, t)]
                .filter(Boolean)
                .join(' · ')}
              onBack={() => setDetail(null)}
              onClose={() => changeOpen(false)}
              onNavigate={() => changeOpen(false)}
              onCompleted={refresh}
            />
          ) : (
            <>
              <div className="flex min-h-16 shrink-0 items-center justify-between border-b border-border/80 px-5 pr-14 sm:px-6">
                <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={refresh}
                  aria-label={t('common.refresh')}
                  title={t('common.refresh')}
                >
                  <ArrowsClockwise className="size-4" />
                </Button>
              </div>
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
                {error ? (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                ) : items?.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                    <ListChecks className="size-10 opacity-45" />
                    {t('common.empty')}
                  </div>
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
              </div>
              <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border/80 bg-muted/20 px-5 py-3 sm:px-6">
                {selected && (
                  <Button
                    variant="outline"
                    className="max-w-full"
                    onClick={() => {
                      changeOpen(false);
                      navigate(agentPath('/tasks', selected));
                    }}
                  >
                    <span className="truncate">{t('agx.nodeTasks', { name: selected.name })}</span>
                    <ArrowRight className="size-4" />
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={() => {
                    changeOpen(false);
                    navigate('/tasks');
                  }}
                >
                  {t('common.viewAll')} <ArrowRight className="size-4" />
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
