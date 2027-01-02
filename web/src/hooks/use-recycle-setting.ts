import { useState } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import { useRequestReview } from '@/hooks/use-request-review';
import { api, errorMessage } from '@/lib/api';
import { useConfirm } from '@/hooks/use-confirm';

const path = '/files/recycle';

export function useRecycleSetting() {
  const { review, refresh, error } = useRequestReview<{ enabled: boolean }>(path, true);
  const [saving, setSaving] = useState(false);
  const { t } = useI18n();
  const confirm = useConfirm();
  async function update(enabled: boolean) {
    if (!review || saving) return;
    if (
      !enabled &&
      !(await confirm({
        title: t('fs.disableRecycle'),
        description: t('fs.disableRecycleHint'),
        destructive: true,
      }))
    )
      return;
    setSaving(true);
    try {
      await api.put(path, { enabled }, true);
      refresh();
      toast.success(t('common.changesSaved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return { enabled: review?.enabled ?? true, disabled: !review || saving, error, update };
}
