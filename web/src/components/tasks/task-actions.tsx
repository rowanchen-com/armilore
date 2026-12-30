import { ArrowCounterClockwise, StopCircle } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Link } from 'react-router';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { isReplacementBatch } from '@/lib/tasks/actions';

export interface TaskSummary {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  progress?: number | null;
  created_at: number;
  finished_at?: number | null;
  server_time: number;
  cancellable: boolean;
  cancelling: boolean;
  retryable: boolean;
  retry_count: number;
  max_retries: number;
  retried_by: number;
}

export function CancelTask({
  id,
  remoteBatch,
  tableMaintenance,
  action,
  websiteBatch,
  backupSet,
  onChange,
}: {
  id: number;
  remoteBatch?: boolean;
  tableMaintenance?: boolean;
  action?: string;
  websiteBatch?: boolean;
  backupSet?: 'website' | 'database' | null;
  onChange?: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  return (
    <AsyncButton
      variant="outline"
      size="sm"
      confirm={{
        title: t('tkx.cancel') + ' #' + id,
        description: t(
          tableMaintenance
            ? 'tableOps.cancelHint'
            : action === 'files.copy' || action === 'files.move'
              ? 'fs.transferCancel'
              : action === 'files.extract'
                ? 'fs.unpackCancel'
                : action === 'files.compress'
                  ? 'fs.packCancel'
                  : action === 'files.download'
                    ? 'fs.fetchCancel'
                    : action === 'http'
                      ? 'jobs.httpStop'
                      : backupSet === 'database'
                        ? 'jobs.stopDbSet'
                        : backupSet
                          ? 'jobs.stopSiteSet'
                          : websiteBatch
                            ? 'siteBatch.cancelHint'
                            : remoteBatch
                              ? 'containers.remoteCancelHint'
                              : 'tkx.stopWarning',
        ),
        destructive: true,
      }}
      onClick={async () => {
        await api.post(`/tasks/${id}/cancel`, {});
        toast.success(t(tableMaintenance ? 'tableOps.cancelHint' : 'tkx.cancelled'));
        await onChange?.();
      }}
    >
      <StopCircle className="size-3.5 text-destructive" />
      {t('tkx.cancel')}
    </AsyncButton>
  );
}

export function TaskActions({
  task,
  onChange,
  onViewRetry,
  onNavigate,
}: {
  task: TaskSummary;
  onViewRetry: (id: number) => void;
  onNavigate?: () => void;
  onChange: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  if (task.action === 'website.batch') {
    return (
      <>
        <Button variant="outline" size="sm" asChild>
          <Link to={'/websites?batch=' + task.id} onClick={onNavigate}>
            {t('siteBatch.history')}
          </Link>
        </Button>
        {task.status === 'running' && task.cancellable && !task.cancelling && (
          <CancelTask id={task.id} websiteBatch onChange={onChange} />
        )}
      </>
    );
  }
  if (task.status === 'running' && task.cancellable && !task.cancelling) {
    return (
      <CancelTask
        id={task.id}
        tableMaintenance={task.action.startsWith('sql.')}
        action={task.action}
        backupSet={
          task.action === 'database.backup'
            ? 'database'
            : task.action === 'website.backup'
              ? 'website'
              : null
        }
        remoteBatch={
          isReplacementBatch(task.action) ||
          (task.package.startsWith('node:') && task.action.startsWith('batch.'))
        }
        onChange={onChange}
      />
    );
  }
  if (task.retried_by > 0) {
    return (
      <Button
        size="sm"
        variant="link"
        className="font-mono text-xs"
        aria-label={t('tasks.log') + ' #' + task.retried_by}
        onClick={() => onViewRetry(task.retried_by)}
      >
        → #{task.retried_by}
      </Button>
    );
  }
  if (!task.retryable) return null;
  return (
    <AsyncButton
      variant="outline"
      size="sm"
      onClick={async () => {
        const retry = await api.post<{ id: number }>(`/tasks/${task.id}/retry`, {});
        toast.success(t('tkx.retried'));
        onViewRetry(retry.id);
        await onChange();
      }}
    >
      <ArrowCounterClockwise className="size-3.5" />
      {t('tkx.retry')} ({task.retry_count}/{task.max_retries})
    </AsyncButton>
  );
}
