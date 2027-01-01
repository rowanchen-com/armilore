import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import type { ApplyResponse, SiteReview } from '../types';
import type { Snapshot, WorkbenchProps } from './types';

export function useWorkbenchConfig({ site, onSaved, onClose }: WorkbenchProps, formDirty: boolean) {
  const { t } = useI18n();
  const [cacheRefreshable, setCacheRefreshable] = useState(false);
  const [siteRevision, setSiteRevision] = useState(site.revision);
  const [custom, setCustom] = useState(site.custom_config);
  const [maintenanceReady, setMaintenanceReady] = useState(!site.custom_config);
  const [revision, setRevision] = useState('');
  const [rawContent, setRawContent] = useState('');
  const [rawPath, setRawPath] = useState('');
  const [hasRollback, setHasRollback] = useState(false);

  const [baseline, setBaseline] = useState('');
  const [previous, setPrevious] = useState<Snapshot>();
  const [review, setReview] = useState<SiteReview>();
  const [compare, setCompare] = useState(false);
  const [reset, setReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [stale, setStale] = useState(false);
  const rawDirty = rawContent !== baseline;
  const dirty = rawDirty || formDirty;

  const loadRaw = useCallback(
    async (expected: number, signal?: AbortSignal) => {
      try {
        const res = await apiRequest<{
          content: string;
          path: string;
          has_rollback: boolean;
          site_revision: number;
          custom_config: boolean;
          maintenance_ready: boolean;
          cache_refreshable: boolean;
          revision: string;
        }>(`/websites/${site.id}/raw-config`, { signal });
        if (signal?.aborted) return;
        setIssue('');
        if (res.site_revision !== expected) {
          setRevision('');
          setStale(true);
          return;
        }
        setSiteRevision(res.site_revision);
        setCustom(res.custom_config);
        setMaintenanceReady(res.maintenance_ready);
        setCacheRefreshable(res.cache_refreshable);
        setRevision(res.revision);
        setRawContent(res.content);
        setBaseline(res.content);
        setRawPath(res.path);
        setHasRollback(res.has_rollback);
      } catch (e) {
        if (!signal?.aborted) setIssue(errorMessage(e));
      }
    },
    [site.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(() => {
      if (signal.aborted) return;
      void loadRaw(site.revision, signal);
    });
    return () => controller.abort();
  }, [loadRaw, site.revision]);

  async function mutate(action: () => Promise<void>, closeAfterSave = false) {
    if (busy || !revision) return;
    setBusy(true);
    setIssue('');
    try {
      await action();
      if (closeAfterSave) {
        onClose();
        await onSaved();
        return;
      }
      setSiteRevision(siteRevision + 1);
      setRevision('');
      setPrevious(undefined);
      setCompare(false);
      setBaseline(rawContent);
      await Promise.all([onSaved(), loadRaw(siteRevision + 1)]);
    } catch (e) {
      const message = errorMessage(e);
      setIssue(message);
      toast.error(message);
      await onSaved();
    } finally {
      setReview(undefined);
      setBusy(false);
    }
  }

  async function refreshPageCache() {
    if (dirty || stale || !cacheRefreshable) return;
    await mutate(async () => {
      const result = await api.post<ApplyResponse>('/websites/' + site.id + '/page-cache/refresh', {
        revision: siteRevision,
        config_revision: revision,
      });
      if (!result.applied) throw new Error(result.apply_error || t('web.applyError'));
      toast.success(t('pageCache.refreshed'));
    });
  }

  async function previewPrevious() {
    setBusy(true);
    setIssue('');
    try {
      const result = await api.get<Snapshot>('/websites/' + site.id + '/raw-config?previous=true');
      if (result.site_revision !== siteRevision || result.revision !== revision) {
        setStale(true);
        return;
      }
      setPrevious(result);
    } finally {
      setBusy(false);
    }
  }

  async function requestReview(payload: object) {
    setBusy(true);
    setIssue('');
    try {
      const data = await api.post<SiteReview>('/websites/review', payload);
      if (data.config_revision !== revision) {
        setStale(true);
        return;
      }
      setReview(data);
    } catch (err) {
      const message = t('siteReview.failed') + ' · ' + errorMessage(err);
      setIssue(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }
  async function saveRaw() {
    await mutate(async () => {
      await api.put('/websites/' + site.id + '/raw-config', {
        content: rawContent,
        revision,
        site_revision: siteRevision,
      });
      toast.success(t('wb.savedWorkbench'));
    }, site.site_type === 'proxy');
  }

  async function rollbackRaw() {
    if (!previous) return;
    await mutate(async () => {
      await api.post('/websites/' + site.id + '/rollback', {
        revision,
        site_revision: siteRevision,
        previous_revision: previous.previous_revision,
      });
      toast.success(t('wb.rolledBack'));
    }, site.site_type === 'proxy');
  }

  function resetDraft() {
    setRawContent(baseline);
    setCompare(false);
    setIssue('');
    setReset((n) => n + 1);
  }

  return {
    siteRevision,
    revision,
    custom,
    maintenanceReady,
    cacheRefreshable,
    issue,
    stale,
    busy,
    dirty,
    review,
    setReview,
    requestReview,
    loadRaw,
    mutate,
    refreshPageCache,
    previewPrevious,
    saveRaw,
    rollbackRaw,
    resetDraft,
    rawContent,
    setRawContent,
    rawPath,
    rawDirty,
    baseline,
    previous,
    setPrevious,
    compare,
    setCompare,
    reset,
    hasRollback,
  };
}

export type WorkbenchConfig = ReturnType<typeof useWorkbenchConfig>;
