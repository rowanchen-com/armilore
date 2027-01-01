import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { ApplyResponse, SiteAction, ToggleResponse, Website } from './types';

export function useSiteActions(
  isAdmin: boolean,
  batchBusyIds: ReadonlySet<number>,
  load: (silent: boolean) => Promise<void>,
) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [previewText, setPreviewText] = useState<string | null>(null);
  const pendingActions = useRef(new Map<number, SiteAction>());
  const [busySites, setBusySites] = useState<ReadonlyMap<number, SiteAction>>(() => new Map());

  async function runSiteAction(id: number, action: SiteAction, execute: () => Promise<void>) {
    const pending = pendingActions.current;
    if (!isAdmin || pending.has(id) || batchBusyIds.has(id)) return;
    pending.set(id, action);
    setBusySites(new Map(pending));
    try {
      await execute();
    } catch (err) {
      const failures = {
        apply: 'web.applyFailed',
        toggle: 'web.toggleFailed',
      } as const;
      toast.error(t(failures[action]) + errorMessage(err));
    } finally {
      await load(true);
      pending.delete(id);
      setBusySites(new Map(pending));
    }
  }

  function handleApplySite({ id, revision }: Website) {
    return runSiteAction(id, 'apply', async () => {
      const res = await api.post<ApplyResponse>(`/websites/${id}/apply?revision=${revision}`, {});
      if (res.applied) {
        toast.success(t('web.applySuccess'));
      } else {
        toast.error(
          t('web.applyFailed') +
            (res.apply_error ? errorMessage(res.apply_error) : t('web.applyError')),
        );
      }
    });
  }

  async function handleToggleSite(
    { id, revision, primary_domain, spec }: Website,
    enabled: boolean,
  ) {
    if (!isAdmin || busySites.has(id)) return;
    if (
      enabled &&
      spec?.maintenance?.enabled &&
      !(await confirm({
        title: t('maint.enter', { domain: primary_domain }),
        description: t('maint.summary'),
      }))
    )
      return;
    return runSiteAction(id, 'toggle', async () => {
      const res = await api.post<ToggleResponse>(`/websites/${id}/toggle?revision=${revision}`, {
        enabled,
      });
      if (res.apply_error) {
        toast.error(t('web.toggleApplyFailed') + errorMessage(res.apply_error));
      } else if (res.applied) {
        toast.success(t('web.applySuccess'));
      } else {
        toast.error(t('web.toggleApplyFailed') + t('web.applyError'));
      }
    });
  }

  async function handlePreview(id: number) {
    try {
      const res = await api.get<{ config: string }>(`/websites/${id}/preview`);
      setPreviewText(res.config);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return {
    busySites,
    apply: handleApplySite,
    toggle: handleToggleSite,
    preview: handlePreview,
    previewText,
    closePreview: () => setPreviewText(null),
  };
}
