import { ArrowRight, ListChecks } from '@phosphor-icons/react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { StatusBadge } from '@/components/common/status-badge';
import { RefreshButton } from '@/components/common/refresh-button';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { useMediumScreen } from '@/hooks/use-mobile';
import { agentPath, type AgentTarget } from '@/lib/agent-target';
import { formatTimestamp } from '@/lib/format';
import { taskAction, taskCompletion, taskTarget } from '@/lib/tasks/actions';
import { claimTaskNotice, failedTask, type TaskSummary } from '@/lib/tasks/activity';
import { taskFailure } from '@/lib/tasks/status';
import { cn } from '@/lib/utils';
import { TaskActions } from './task-actions';
import { TaskDuration, TaskLogView } from './task-log-dialog';
import { useTaskActivity } from './use-task-activity';

export function TaskWindow({
  nodes,
  selected,
  mobile,
}: {
  nodes: AgentTarget[];
  selected?: AgentTarget;
  mobile: boolean;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const wide = useMediumScreen();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<TaskSummary | null>(null);
  const [failure, setFailure] = useState<TaskSummary>();
  const { active, items, error, refresh, reset } = useTaskActivity(open, settled);
  const title = t(selected ? 'agx.controllerTasks' : 'nav.tasks');
  const current = active[0];
  const label = current ? title + ' · ' + t('tasks.running') + ' ' + active.length : title;
  const rows = items ?? [];
  const recentFailure = rows.find(
    (task) => failedTask(task) && task.finished_at && task.server_time - task.finished_at <= 30,
  );
  const preferred = detail ?? (wide && items ? (failure ?? recentFailure) : undefined);
  const chosen = preferred
    ? (rows.find((task) => task.id === preferred.id) ?? preferred)
    : wide
      ? rows[0]
      : undefined;

  function heading(task: TaskSummary) {
    return [taskAction(task.action, t), taskTarget(task, t)].filter(Boolean).join(' · ');
  }

  function changeOpen(value: boolean) {
    if (!value) {
      setDetail(null);
      setFailure(undefined);
      reset();
    }
    setOpen(value);
  }

  function settled(tasks: TaskSummary[]) {
    const latestFailure = tasks.find(failedTask);
    if (open && latestFailure) setFailure(latestFailure);
    for (const task of tasks) {
      if (!claimTaskNotice(task, 'summary')) continue;
      const name = heading(task) + ' · ';
      if (task.status === 'success') {
        toast.success(name + taskCompletion(task.action, t));
      } else {
        toast.error(name + taskFailure(task.status, t), {
          action: {
            label: t('logs.viewDetail'),
            onClick: () => {
              setDetail(task);
              changeOpen(true);
            },
          },
        });
      }
    }
  }

  function row(task: TaskSummary) {
    const nodeId = /^node:(\d+):/.exec(task.package)?.[1];
    const node = nodeId
      ? (nodes.find((item) => String(item.id) === nodeId)?.name ?? '#' + nodeId)
      : t('agx.localNode');
    const name = heading(task);
    const running = task.status === 'running';
    const highlighted = chosen?.id === task.id;
    return (
      <li
        key={task.id}
        className={cn(
          'min-w-0 rounded-lg border border-transparent transition-colors hover:bg-muted/60',
          highlighted && 'border-border bg-muted/80',
        )}
      >
        <button
          type="button"
          className="flex w-full min-w-0 cursor-pointer flex-col items-center gap-1.5 rounded-lg px-3 py-2.5 text-left focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setDetail(task)}
          aria-current={highlighted || undefined}
          title={t('logs.viewDetail') + ' · ' + name}
        >
          <span className="flex w-full items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
            <StatusBadge status={task.cancelling ? 'cancelling' : task.status} />
          </span>
          <span className="flex w-full items-center gap-2 text-xs text-muted-foreground tabular-nums">
            <span className="min-w-0 flex-1 truncate">
              #{task.id} · {node}
              {!nodeId && task.package && !name.includes(task.package) && ' · ' + task.package}
            </span>
            <span className="shrink-0">
              {running ? (
                <TaskDuration task={task} />
              ) : (
                formatTimestamp(task.finished_at ?? task.created_at)
              )}
            </span>
          </span>
        </button>
        <div className="flex flex-wrap items-center justify-end gap-2 px-3 pb-2 empty:hidden">
          {running && task.progress != null && (
            <div className="flex min-w-24 flex-1 items-center gap-2">
              <ProgressBar
                className="min-w-0 flex-1"
                max={100}
                value={task.progress}
                aria-label={name}
              />
              <span className="text-xs tabular-nums">{task.progress}%</span>
            </div>
          )}
          <TaskActions
            task={task}
            onNavigate={() => changeOpen(false)}
            onChange={refresh}
            onViewRetry={(id) => setDetail(rows.find((row) => row.id === id) ?? { ...task, id })}
          />
        </div>
      </li>
    );
  }

  function section(heading: string, tasks: TaskSummary[]) {
    if (!tasks.length) return null;
    return (
      <section>
        <h3 className="mb-1.5 flex items-center gap-2 px-3 text-sm font-semibold">
          {heading}
          <span className="rounded-md bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">
            {tasks.length}
          </span>
        </h3>
        <ul className="space-y-1">{tasks.map(row)}</ul>
      </section>
    );
  }

  return (
    <>
      <Button
        variant="ghost"
        size={!mobile && current ? 'default' : 'icon'}
        className={
          !mobile && current
            ? 'rounded-full bg-muted px-3 text-xs hover:bg-accent'
            : 'relative'
        }
        aria-label={label}
        title={current ? label + ' · ' + heading(current) : label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => changeOpen(true)}
      >
        {!mobile && current ? (
          <>
            <Spinner className="size-4 text-[var(--link)]" />
            <span className="max-w-[clamp(5rem,10vw,11rem)] truncate">{heading(current)}</span>
            {active.length > 1 && <span className="tabular-nums">(+{active.length - 1})</span>}
          </>
        ) : (
          <ListChecks className="size-[19px]" />
        )}
        {mobile && active.length > 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground tabular-nums ring-1 ring-background"
          >
            {active.length > 99 ? '99+' : active.length}
          </span>
        )}
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent drawer scrollable={false} aria-describedby={undefined} className="max-w-5xl">
          <div className="flex min-h-16 shrink-0 items-center justify-between border-b border-border/80 pr-16 pl-5 sm:pl-6">
            <DialogTitle className="truncate text-base font-semibold">{title}</DialogTitle>
            <RefreshButton compact loading={!items && !error} onClick={refresh} />
          </div>
          <div className="flex min-h-0 flex-1">
            {(wide || !chosen) && (
              <div
                className={cn(
                  'flex min-w-0 flex-1 flex-col',
                  chosen && 'md:w-[34%] md:flex-none md:border-r',
                )}
              >
                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-2 py-4 [scrollbar-gutter:stable]">
                  {error && (
                    <p role="alert" className="px-3 text-sm break-words text-destructive">
                      {error}
                    </p>
                  )}
                  {!error && !items && (
                    <p role="status" className="px-3 text-sm text-muted-foreground">
                      {t('common.loading')}
                    </p>
                  )}
                  {!error && items?.length === 0 && (
                    <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                      <ListChecks className="size-10 opacity-45" />
                      {t('common.empty')}
                    </div>
                  )}
                  {section(
                    t('tasks.running'),
                    rows.filter((task) => task.status === 'running'),
                  )}
                  {section(
                    t('dash.recentTasks'),
                    rows.filter((task) => task.status !== 'running'),
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border/80 bg-muted/20 px-4 py-3">
                  {selected && (
                    <Button
                      variant="outline"
                      className="max-w-full"
                      onClick={() => {
                        changeOpen(false);
                        navigate(agentPath('/tasks', selected));
                      }}
                    >
                      <span className="truncate">
                        {t('agx.nodeTasks', { name: selected.name })}
                      </span>
                      <ArrowRight />
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    onClick={() => {
                      changeOpen(false);
                      navigate('/tasks');
                    }}
                  >
                    {t('common.viewAll')} <ArrowRight />
                  </Button>
                </div>
              </div>
            )}
            {chosen && (
              <div className="flex min-w-0 flex-1 flex-col">
                <TaskLogView
                  embedded
                  taskId={chosen.id}
                  title={heading(chosen)}
                  onBack={wide ? undefined : () => setDetail(null)}
                  onClose={() => changeOpen(false)}
                  onNavigate={() => changeOpen(false)}
                  onCompleted={chosen.status === 'running' ? refresh : undefined}
                />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
