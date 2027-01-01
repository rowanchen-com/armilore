import { useState } from 'react';
import { Terminal, X } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import { StatusBadge } from '@/components/common/status-badge';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { taskOutput } from '@/lib/tasks/output';
import type { TaskSnapshot } from '@/lib/tasks/status';

export function InstanceTask({
  task,
  onNavigate,
  onOpenLog,
}: {
  task?: TaskSnapshot;
  onNavigate?: () => void;
  onOpenLog?: (id: number) => void;
}) {
  const [viewing, setViewing] = useState<number | null>(null);
  const { t } = useI18n();
  if (!task) return null;
  const openLog = () => {
    if (onOpenLog) onOpenLog(task.id);
    else setViewing(task.id);
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="tabular-nums"
        onClick={openLog}
      >
        <Terminal className="size-3.5" />
        {t('tasks.log')} #{task.id}
        {task.status === 'running' && task.progress != null && <span>{task.progress}%</span>}
      </Button>
      {task.status === 'unknown' ? (
        <span role="status" className="text-xs text-muted-foreground">
          {t('logs.taskUnknown')}
        </span>
      ) : (
        <StatusBadge status={task.cancelling ? 'cancelling' : task.status} />
      )}
      <DialogPresence>
        {!onOpenLog && (
          <TaskLogDialog taskId={viewing} onClose={() => setViewing(null)} onNavigate={onNavigate} />
        )}
      </DialogPresence>
    </>
  );
}

/**
 * Compact inline live tracker bar embedded inside dialogs/workbenches,
 * eliminating nested modal-on-modal task tracking.
 */
export function InlineTaskBanner({
  task,
  busy = false,
  onOpenLog,
  onDismiss,
}: {
  task?: TaskSnapshot;
  busy?: boolean;
  onOpenLog: (id: number) => void;
  onDismiss?: () => void;
}) {
  const { t } = useI18n();
  if (!task) return null;
  const running = task.status === 'running' || !!task.retrying;
  const lastLine = task.output
    ? taskOutput(task.output, t)
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .at(-1)
    : undefined;

  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/80 bg-muted/35 px-5 py-2.5 text-xs sm:px-6"
    >
      <div className="flex items-center gap-2">
        {running && <Spinner className="size-3.5 text-primary" />}
        <span className="font-mono font-medium text-foreground tabular-nums">#{task.id}</span>
        {task.status === 'unknown' ? (
          <span className="text-muted-foreground">{t('logs.taskUnknown')}</span>
        ) : (
          <StatusBadge status={task.cancelling ? 'cancelling' : task.status} />
        )}
      </div>

      {running ? (
        <div className="flex min-w-28 flex-1 items-center gap-2.5">
          <ProgressBar
            value={task.progress}
            max={100}
            className="max-w-44 flex-1"
            aria-label={`${t('tasks.log')} #${task.id}`}
          />
          {task.progress != null && (
            <span className="font-medium text-foreground tabular-nums">{task.progress}%</span>
          )}
          {lastLine && (
            <span className="hidden min-w-0 flex-1 truncate font-mono text-muted-foreground md:inline">
              {lastLine}
            </span>
          )}
        </div>
      ) : (
        lastLine && (
          <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">{lastLine}</span>
        )
      )}

      <div className="ml-auto flex items-center gap-1.5">
        <Button type="button" size="xs" variant="outline" onClick={() => onOpenLog(task.id)}>
          <Terminal className="size-3.5" />
          {t('tasks.log')}
        </Button>
        {!running && !busy && onDismiss && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t('common.close')}
            onClick={onDismiss}
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
