import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, apiRequest, ApiRequestError, errorMessage } from '@/lib/api';
import type { InstalledAppInstance, WorkbenchProfile } from '@/lib/apps/types';
import { useI18n } from '@/hooks/use-i18n';

export function useConfiguration(
  instance: Pick<InstalledAppInstance, 'install_id' | 'version' | 'deep_manage'>,
) {
  const { t } = useI18n();
  const { install_id, version, deep_manage } = instance;
  const [profile, setProfile] = useState<WorkbenchProfile | null>(null);
  const [latest, setLatest] = useState<WorkbenchProfile>();
  const [loadingProfile, setLoadingProfile] = useState(deep_manage);
  const [saving, setSaving] = useState<'tune' | 'config'>();
  const [error, setError] = useState('');
  const [tuneValues, setTuneValues] = useState<Record<string, string>>({});
  const [rawPrimary, setRawPrimary] = useState('');
  const [rawSecondary, setRawSecondary] = useState('');
  const [rawGlobal, setRawGlobal] = useState('');
  const primaryChanged = !!profile && rawPrimary !== profile.config_content;
  const secondaryChanged = !!profile && rawSecondary !== profile.secondary_config_content;
  const globalChanged =
    !!profile?.global_config_path && rawGlobal !== (profile.global_config_content ?? '');
  const rawChanged = primaryChanged || secondaryChanged || globalChanged;
  const changedSettings = Object.entries(tuneValues).filter(
    ([key, value]) => profile?.tune[key] !== value,
  );
  const request = useRef(0);
  const read = useCallback(
    (signal?: AbortSignal) => {
      return apiRequest<WorkbenchProfile>(`/apps/installed/${install_id}/workbench`, {
        silent: true,
        signal,
      });
    },
    [install_id],
  );
  const accept = useCallback((next: WorkbenchProfile) => {
    setProfile(next);
    setRawPrimary(next.config_content);
    setRawSecondary(next.secondary_config_content);
    setRawGlobal(next.global_config_content ?? '');
    setTuneValues(next.tune);
    setLatest(undefined);
    setError('');
  }, []);
  const refresh = useCallback(async () => {
    if (!deep_manage) return;
    const n = ++request.current;
    try {
      const data = await read();
      if (n === request.current) accept(data);
    } catch (err) {
      if (n === request.current) setError(errorMessage(err));
    } finally {
      if (n === request.current) setLoadingProfile(false);
    }
  }, [accept, read, deep_manage]);

  const receive = useEffectEvent((next: WorkbenchProfile) => {
    if (rawChanged || changedSettings.length) {
      setLatest(next);
    } else {
      accept(next);
    }
  });
  useEffect(() => {
    if (!deep_manage) return;
    const controller = new AbortController();
    const n = ++request.current;
    const current = () => !controller.signal.aborted && request.current === n;
    void read(controller.signal)
      .then((next) => {
        if (current()) receive(next);
      })
      .catch((err: unknown) => {
        if (current()) setError(errorMessage(err));
      })
      .finally(() => {
        if (current()) setLoadingProfile(false);
      });
    return () => controller.abort();
  }, [read, deep_manage, version]);

  function discard() {
    if (profile) accept(profile);
  }
  function resolve(keepDraft: boolean) {
    if (!latest) return;
    accept(latest);
    if (keepDraft) {
      if (primaryChanged) setRawPrimary(rawPrimary);
      if (secondaryChanged) setRawSecondary(rawSecondary);
      if (globalChanged) setRawGlobal(rawGlobal);
      if (changedSettings.length)
        setTuneValues({ ...latest.tune, ...Object.fromEntries(changedSettings) });
    }
  }

  async function save(kind: 'config' | 'tune') {
    if (!profile?.editable || saving || loadingProfile || latest) return;
    if (profile.version !== version) {
      try {
        setLatest(await read());
      } catch (err) {
        setError(errorMessage(err));
      }
      return;
    }
    const fields =
      kind === 'tune'
        ? { values: Object.fromEntries(changedSettings) }
        : {
            primary: primaryChanged ? rawPrimary : undefined,
            secondary: secondaryChanged ? rawSecondary : undefined,
            global: globalChanged ? rawGlobal : undefined,
          };
    const n = ++request.current;
    setError('');
    setSaving(kind);
    try {
      const result = await api.put<{ reload_pending: boolean }>(
        `/apps/installed/${install_id}/workbench/${kind}`,
        {
          target: { version, revision: profile.config_revision },
          ...fields,
        },
      );
      if (request.current === n) {
        toast.success(t(result.reload_pending ? 'apps.workbench.savedStopped' : 'common.success'));
        await refresh();
      }
    } catch (err) {
      if (request.current !== n) return;
      if (err instanceof ApiRequestError && err.status === 409) {
        try {
          const server = await read();
          if (request.current !== n) return;
          if (server.config_error || !server.editable)
            setError(server.config_error || t('apps.workbench.readOnlyConfig'));
          else setLatest(server);
        } catch (readError) {
          if (request.current === n) setError(errorMessage(readError));
        }
      } else setError(errorMessage(err));
    } finally {
      setSaving(undefined);
    }
  }

  return {
    profile,
    latest,
    resolve,
    discard,
    cancelReview: () => setLatest(undefined),
    error,
    savingTune: saving === 'tune',
    savingConfig: saving === 'config',
    save,
    loadingProfile,
    reload: () => {
      setLoadingProfile(true);
      void refresh();
    },
    primaryChanged,
    secondaryChanged,
    globalChanged,
    rawChanged,
    changedSettings,
    tuneValues,
    setTuneValues,
    rawPrimary,
    rawSecondary,
    rawGlobal,
    setRawPrimary,
    setRawSecondary,
    setRawGlobal,
  };
}

export type Configuration = ReturnType<typeof useConfiguration>;
