import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth, type SessionState } from '@/hooks/use-auth';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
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
// Each sign-in gets its own cache, including permissions, repo details and host paths.
const snapshots = new WeakMap<SessionState, Snapshot>();

function hasRunningApp(data: Snapshot) {
  return (
    data.apps.some((app) => app.running_task_id) ||
    data.installed.some((inst) => inst.running_task_id)
  );
}

export function useAppCatalog({ pollIdle = false, trackProgress = false } = {}) {
  const { session } = useAuth();
  const [page, setPage] = useState(() => ({ session, data: session && snapshots.get(session) }));
  const current =
    (page.session === session ? page.data : session && snapshots.get(session)) ?? empty;
  const { apps, installed, settings: storeSettings, hostLimits, loaded } = current;
  const settingsRevision = useRef(0);
  const [readySession, setReadySession] = useState<SessionState | null>(null);
  useEffect(() => {
    if (session && page.session === session && page.data) snapshots.set(session, page.data);
  }, [page, session]);

  const readCatalog = useCallback(
    async (read: PollFetcher, signal: AbortSignal, background: boolean) => {
      if (!session) return;
      const revision = settingsRevision.current;
      const previous = snapshots.get(session) ?? empty;
      const settings = read<StoreSettings>('/apps/settings');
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
          const prior = old.session === session && old.data ? old.data : previous;
          if (prior.instancesLoaded && prior.installed === installed) return old;
          return { session, data: { ...prior, installed, instancesLoaded: true } };
        });
      });
      const [catalog, instances, preferences, limits] = await Promise.allSettled([
        read<AppPackage[]>('/apps'),
        installedList,
        settings,
        background ? Promise.resolve(previous.hostLimits) : read<HostLimits>('/apps/host-limits'),
      ]);
      signal.throwIfAborted();
      const acceptSettings = revision === settingsRevision.current;
      setPage((old) => {
        const prior = old.session === session && old.data ? old.data : previous;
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
      data: { ...(old.session === session ? (old.data ?? empty) : empty), settings },
    }));
  }

  function markSyncing() {
    settingsRevision.current++;
    setPage((old) => {
      if (old.session !== session || !old.data?.settings) return old;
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
