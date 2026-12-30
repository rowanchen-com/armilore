import { useState } from 'react';
import { StatusBadge } from '@/components/common/status-badge';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { TaskSnapshot } from '@/lib/tasks/status';

export function InstanceTask({
  task,
  onNavigate,
}: {
  task?: TaskSnapshot;
  onNavigate?: () => void;
}) {
  const [viewing, setViewing] = useState<number | null>(null);
  const { t } = useI18n();
  if (!task) return null;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="tabular-nums"
        onClick={() => setViewing(task.id)}
      >
        {t('tasks.log')} #{task.id}
        {task.status === 'running' && task.progress != null && <span>{task.progress}%</span>}
      </Button>
      {task.status === 'unknown' ? (
        <span role="status">{t('logs.taskUnknown')}</span>
      ) : (
        <StatusBadge status={task.cancelling ? 'cancelling' : task.status} />
      )}
      <TaskLogDialog taskId={viewing} onClose={() => setViewing(null)} onNavigate={onNavigate} />
    </>
  );
}
