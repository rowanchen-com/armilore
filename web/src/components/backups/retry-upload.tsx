import type { SubmittedTask } from '@/lib/tasks/status';
import { AsyncButton } from '@/components/common/async-button';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';

export interface PendingUpload {
  id: number;
  storage_id: number;
  storage_name: string;
  sha256: string;
  filename: string;
}

export function RetryUpload({
  record,
  disabled,
  onSubmitted,
  onBusy,
}: {
  record: PendingUpload;
  disabled?: boolean;
  onSubmitted: (job: SubmittedTask) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <AsyncButton
      size="sm"
      variant="outline"
      disabled={disabled}
      confirm={{
        title: t('jobs.reupload') + ' · #' + record.id,
        description: t('jobs.uploadAgainHint', {
          file: record.filename,
          target: record.storage_name,
        }),
        confirmText: t('jobs.reupload'),
      }}
      onClick={async () => {
        onBusy?.(true);
        try {
          const job = await api.post<SubmittedTask>('/backup-records/' + record.id + '/upload', {
            storage_id: record.storage_id,
            sha256: record.sha256,
          });
          onSubmitted(job);
        } finally {
          onBusy?.(false);
        }
      }}
    >
      {t('jobs.reupload')}
    </AsyncButton>
  );
}
