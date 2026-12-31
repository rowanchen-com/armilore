import { X } from '@phosphor-icons/react';
import { StatusBadge } from '@/components/common/status-badge';
import type { TaskSummary } from '@/components/tasks/task-actions';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';
import { TableCell, TableRow } from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';

interface Props {
  task: TaskSummary;
  showLog: (id: number) => void;
  dismiss: (id: number) => void;
}

export function SiteCloneRow({ task, showLog, dismiss }: Props) {
  const { t } = useI18n();
  const running = task.status === 'running';
  return (
    <TableRow>
      <TableCell colSpan={10}>
        <div className="flex flex-wrap items-center gap-3" role={running ? 'status' : 'alert'}>
          <StatusBadge status={task.cancelling ? 'cancelling' : task.status} />
          <span className="text-muted-foreground">
            {t('clone.title')} #{task.id}
          </span>
          <span className="font-medium wrap-anywhere">{task.target}</span>
          {running && task.progress != null && (
            <>
              <ProgressBar
                className="w-28"
                aria-label={task.target}
                max={100}
                value={task.progress}
              />
              <span className="text-xs font-medium tabular-nums">{task.progress}%</span>
            </>
          )}
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => showLog(task.id)}>
            {t('logs.act.viewLogs')}
          </Button>
          {!running && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('common.close')}
              onClick={() => dismiss(task.id)}
            >
              <X />
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}
