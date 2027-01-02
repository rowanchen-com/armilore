import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth, type SessionState } from '@/hooks/use-auth';
import { getCachedResponse } from '@/lib/query-cache';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { appLogoGeneration, prefetchAppLogos } from '@/lib/apps/logo-cache';
import { observeStoreSync, watchStoreSync } from '@/lib/apps/store-sync';
import { onTasksSettled } from '@/lib/tasks/activity';
import type { AppPackage, HostLimits, InstalledAppInstance, StoreSettings } from '@/lib/apps/types';

interface Snapshot {
  apps: AppPackage[];
  installed: InstalledAppInstance[];
  settings?: StoreSettings;
  hostLimits: HostLimits | null;
  loaded: boolean;
  instancesLoaded: boolean;
}

const empty: Snapshot = {
  apps: [],
  installed: [],
  hostLimits: null,
  loaded: false,
  instancesLoaded: false,
};

// Use the same TTL, session boundary and write invalidations as the other pages.
function cachedCatalog(): Snapshot {
  const apps = getCachedResponse<AppPackage[]>('/apps');
  const installed = getCachedResponse<InstalledAppInstance[]>('/apps/installed');
  return {
    apps: apps ?? [],
    installed: installed ?? [],
    settings: getCachedResponse<StoreSettings>('/apps/settings'),
    hostLimits: getCachedResponse<HostLimits>('/apps/host-limits') ?? null,
    loaded: apps !== undefined,
    instancesLoaded: installed !== undefined,
  };
}

function hasRunningApp(data: Snapshot) {
  return (
    data.apps.some((app) => app.running_task_id) ||
    data.installed.some((inst) => inst.running_task_id)
  );
}

export function useAppCatalog({ pollIdle = false, trackProgress = false } = {}) {
  const { session } = useAuth();
  const [page, setPage] = useState(() => ({ session, data: session ? cachedCatalog() : empty }));
  const current = page.session === session ? page.data : empty;
  const latest = useRef(current);
  const { apps, installed, settings: storeSettings, hostLimits, loaded } = current;
  const settingsRevision = useRef(0);
  const [readySession, setReadySession] = useState<SessionState | null>(null);
  useEffect(() => {
    latest.current = current;
  }, [current]);
  useEffect(() => {
    prefetchAppLogos(installed.filter((item) => item.has_logo).map((item) => item.package));
  }, [installed, storeSettings?.last_sync_success_at, storeSettings?.last_sync_commit]);

  const readCatalog = useCallback(
    async (read: PollFetcher, signal: AbortSignal, background: boolean) => {
      if (!session) return;
      const revision = settingsRevision.current;
      const previous = latest.current;
      const generation = appLogoGeneration();
      const settings = read<StoreSettings>('/apps/settings').then((value) => {
        signal.throwIfAborted();
        if (revision === settingsRevision.current && generation === appLogoGeneration()) {
          observeStoreSync(value);
        }
        return value;
      });
      // Sync can take minutes. Only fetch both lists again once the new checkout is ready.
      if (
        background &&
        previous.settings?.last_sync_status === 'syncing' &&
        !hasRunningApp(previous)
      ) {
        const status = await settings;
        if (status.last_sync_status === 'syncing') return;
      }
      // Installed instances carry their own actions and mounts. A workbench can
      // paint from this list before the store, preferences and limits arrive.
      const installedList = read<InstalledAppInstance[]>('/apps/installed').then((installed) => {
        signal.throwIfAborted();
        setPage((old) => {
          const prior = old.session === session ? old.data : previous;
          if (prior.instancesLoaded && prior.installed === installed) return old;
          return { session, data: { ...prior, installed, instancesLoaded: true } };
        });
      });
      const [catalog, instances, preferences, limits] = await Promise.allSettled([
        read<AppPackage[]>('/apps'),
        installedList,
        settings,
        background && previous.hostLimits
          ? Promise.resolve(previous.hostLimits)
          : read<HostLimits>('/apps/host-limits'),
      ]);
      signal.throwIfAborted();
      const acceptSettings = revision === settingsRevision.current;
      setPage((old) => {
        const prior = old.session === session ? old.data : previous;
        return {
          session,
          data: {
            ...prior,
            apps: catalog.status === 'fulfilled' ? catalog.value : prior.apps,
            settings:
              acceptSettings && preferences.status === 'fulfilled'
                ? preferences.value
                : prior.settings,
            hostLimits: limits.status === 'fulfilled' ? limits.value : prior.hostLimits,
            loaded: prior.loaded || catalog.status === 'fulfilled',
          },
        };
      });
      if (instances.status === 'fulfilled') setReadySession(session);
      for (const item of [instances, catalog, preferences, limits]) {
        if (item.status === 'rejected') throw item.reason;
      }
    },
    [session],
  );

  const syncing = storeSettings?.last_sync_status === 'syncing';
  const {
    loading: refreshing,
    loadError,
    refresh: handleRefresh,
    refreshSilent: loadAll,
  } = usePolling(readCatalog, {
    trackProgress,
    delayMs: 0,
    timeoutMs: 30000,
    pollMs: syncing || hasRunningApp(current) ? 3000 : pollIdle ? 30000 : 0,
  });
  useEffect(() => {
    if (!session) return;
    return onTasksSettled((tasks) => {
      const { apps, installed } = latest.current;
      if (
        tasks.some(
          (task) =>
            task.action === 'sync' ||
            task.action === 'catalog.refresh' ||
            apps.some((app) => app.running_task_id === task.id || app.id === task.package) ||
            installed.some(
              (inst) => inst.running_task_id === task.id || inst.package === task.package,
            ),
        )
      )
        void loadAll();
    });
  }, [session, loadAll]);
  const pkgById = useCallback(
    (id: string | null) => (id ? (apps.find((a) => a.id === id) ?? null) : null),
    [apps],
  );
  const instById = useCallback(
    (id: number | null) =>
      id != null ? (installed.find((i) => i.install_id === id) ?? null) : null,
    [installed],
  );

  function updateSettings(settings: StoreSettings) {
    settingsRevision.current++;
    setPage((old) => ({
      session,
      data: { ...(old.session === session ? old.data : empty), settings },
    }));
  }

  function markSyncing() {
    watchStoreSync();
    settingsRevision.current++;
    setPage((old) => {
      if (old.session !== session || !old.data.settings) return old;
      return {
        session,
        data: { ...old.data, settings: { ...old.data.settings, last_sync_status: 'syncing' } },
      };
    });
    if (!storeSettings) handleRefresh();
  }

  return {
    loaded,
    // A cached match can be displayed immediately. Missing-instance and
    // install decisions still wait for this catalog read to complete.
    instancesLoaded: session != null && current.instancesLoaded,
    instancesReady: session != null && readySession === session,
    apps,
    installed,
    storeSettings,
    hostLimits,
    refreshing,
    loadError,
    syncing,
    markSyncing,
    pkgById,
    instById,
    loadAll,
    handleRefresh,
    updateSettings,
  };
}
