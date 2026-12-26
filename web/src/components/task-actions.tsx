import { ArrowCounterClockwise, StopCircle } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';

export interface TaskSummary {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  progress?: number | null;
  created_at: number;
  finished_at?: number | null;
  cancellable: boolean;
  cancelling: boolean;
  retryable: boolean;
  retry_count: number;
  max_retries: number;
  retried_by: number;
}

export function TaskActions({
  task,
  onChange,
}: {
  task: TaskSummary;
  onChange: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  if (task.status === 'running' && task.cancellable && !task.cancelling) {
    return (
      <AsyncButton
        variant="outline"
        size="sm"
        confirm={{
          title: t('tkx.cancel') + ' #' + task.id,
          description: t('tkx.stopWarning'),
          destructive: true,
        }}
        onClick={async () => {
          await api.post(`/tasks/${task.id}/cancel`, {});
          toast.success(t('tkx.cancelled'));
          await onChange();
        }}
      >
        <StopCircle className="size-3.5 text-destructive" />
        {t('tkx.cancel')}
      </AsyncButton>
    );
  }
  if (task.retried_by > 0) {
    return <span className="font-mono text-xs">→ #{task.retried_by}</span>;
  }
  if (!task.retryable) return null;
  return (
    <AsyncButton
      variant="outline"
      size="sm"
      onClick={async () => {
        await api.post(`/tasks/${task.id}/retry`, {});
        toast.success(t('tkx.retried'));
        await onChange();
      }}
    >
      <ArrowCounterClockwise className="size-3.5" />
      {t('tkx.retry')} ({task.retry_count}/{task.max_retries})
    </AsyncButton>
  );
}
