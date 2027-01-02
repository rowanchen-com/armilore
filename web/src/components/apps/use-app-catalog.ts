import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth, type SessionState } from '@/hooks/use-auth';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { appLogoGeneration, getCachedAppLogo, prefetchAppLogos } from '@/lib/apps/logo-cache';
import { observeStoreSync, onStoreSynced, watchStoreSync } from '@/lib/apps/store-sync';
import { onTasksSettled } from '@/lib/tasks/activity';
import type { AppPackage, HostLimits, InstalledAppInstance, StoreSettings } from '@/lib/apps/types';

interface Snapshot {
  apps: AppPackage[];
  installed: InstalledAppInstance[];
  settings?: StoreSettings;
  hostLimits: HostLimits | null;
  loaded: boolean;
  instancesLoaded: boolean;
  received?: { generation: number; revision: number };
}

const empty: Snapshot = {
  apps: [],
  installed: [],
  hostLimits: null,
  loaded: false,
  instancesLoaded: false,
};

// Incomplete snapshots can reuse a blob, but cannot fetch a logo from an
// unverified checkout. Keep installed apps usable if the store is unavailable.
function cachedLogos<T extends AppPackage | InstalledAppInstance>(rows: T[]): T[] {
  return rows.map((row) =>
    row.has_logo && !getCachedAppLogo('package' in row ? row.package : row.id)
      ? { ...row, has_logo: false }
      : row,
  );
}

function cachedCatalog(): Snapshot {
  const apps = getCachedResponse<AppPackage[]>('/apps');
  const installed = getCachedResponse<InstalledAppInstance[]>('/apps/installed');
  return {
    apps: cachedLogos(apps ?? []),
    installed: cachedLogos(installed ?? []),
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
  // React may batch setPage. Only notify logo subscribers once the matching
  // rows have committed and removed cards have unmounted.
  useLayoutEffect(() => {
    latest.current = current;
    const { received, settings, installed } = current;
    if (
      !received ||
      !settings ||
      received.revision !== settingsRevision.current ||
      received.generation !== appLogoGeneration()
    )
      return;
    if (observeStoreSync(settings)) {
      prefetchAppLogos(
        installed.filter((item) => item.has_logo === true).map((item) => item.package),
      );
    }
  }, [current]);

  const readCatalog = useCallback(
    async (read: PollFetcher, signal: AbortSignal, background: boolean) => {
      if (!session) return;
      const revision = settingsRevision.current;
      const previous = latest.current;
      const generation = appLogoGeneration();
      // Hydration is handled by cachedCatalog. Never mix independent cache
      // hits with fresh responses in the same checkout.
      const settings = read<StoreSettings>('/apps/settings', null);
      const waiting = previous.settings?.last_sync_status === 'syncing';
      const checkFirst = waiting || !previous.settings || background;
      if (checkFirst) {
        const status = await settings.catch(() => undefined);
        signal.throwIfAborted();
        if (revision !== settingsRevision.current || generation !== appLogoGeneration()) return;
        if (background && status?.last_sync_status === 'syncing') {
          if (!waiting)
            setPage({ session, data: { ...previous, settings: status, received: undefined } });
          watchStoreSync();
          return;
        }
      }
      const readApps = () => read<AppPackage[]>('/apps', null);
      const readInstalled = () => read<InstalledAppInstance[]>('/apps/installed', null);
      const writers = ['/apps', '/apps/installed', '/apps/settings'].map((path) =>
        cacheWriter(path, signal),
      );
      try {
        const [catalog, instances, preferences, limits] = await Promise.allSettled([
          readApps(),
          readInstalled(),
          settings,
          background && previous.hostLimits
            ? Promise.resolve(previous.hostLimits)
            : read<HostLimits>('/apps/host-limits'),
        ]);
        signal.throwIfAborted();
        if (revision !== settingsRevision.current || generation !== appLogoGeneration()) return;
        if (
          catalog.status === 'rejected' ||
          instances.status === 'rejected' ||
          preferences.status === 'rejected'
        ) {
          setPage({
            session,
            data: {
              ...previous,
              received: undefined,
              apps: catalog.status === 'fulfilled' ? cachedLogos(catalog.value) : previous.apps,
              installed:
                instances.status === 'fulfilled'
                  ? cachedLogos(instances.value)
                  : previous.installed,
              loaded: previous.loaded || catalog.status === 'fulfilled',
              instancesLoaded: previous.instancesLoaded || instances.status === 'fulfilled',
              // Keep repair, sync and offline import available even if the current
              // catalog cannot be indexed.
              settings: preferences.status === 'fulfilled' ? preferences.value : previous.settings,
              hostLimits: limits.status === 'fulfilled' ? limits.value : previous.hostLimits,
            },
          });
          if (instances.status === 'fulfilled') setReadySession(session);
          if (catalog.status === 'rejected') throw catalog.reason;
          if (instances.status === 'rejected') throw instances.reason;
          if (preferences.status === 'rejected') throw preferences.reason;
        }
        const next = preferences.value;
        let apps = catalog.value;
        let installed = instances.value;
        // An automatic sync may have completed between the parallel reads.
        // On this rare transition, re-read both lists after the new commit.
        if (
          !checkFirst &&
          previous.settings &&
          (next.last_sync_commit !== previous.settings.last_sync_commit ||
            next.last_sync_success_at !== previous.settings.last_sync_success_at)
        ) {
          [apps, installed] = await Promise.all([readApps(), readInstalled()]);
          signal.throwIfAborted();
          if (revision !== settingsRevision.current || generation !== appLogoGeneration()) return;
        }
        writers[0].save(apps);
        writers[1].save(installed);
        writers[2].save(next);
        setPage({
          session,
          data: {
            apps,
            installed,
            settings: next,
            loaded: true,
            instancesLoaded: true,
            hostLimits: limits.status === 'fulfilled' ? limits.value : previous.hostLimits,
            received: { revision, generation },
          },
        });
        setReadySession(session);
        if (limits.status === 'rejected') throw limits.reason;
      } finally {
        for (const writer of writers) writer.dispose();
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
    return onStoreSynced(() => void loadAll());
  }, [session, loadAll]);
  useEffect(() => {
    if (!session) return;
    return onTasksSettled((tasks) => {
      const { apps, installed } = latest.current;
      if (
        tasks.some(
          (task) =>
            task.action === 'sync' ||
            task.action === 'catalog.refresh' ||
            task.action === 'catalog.import' ||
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
