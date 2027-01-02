import { apiRequest } from '@/lib/api';
import { invalidateQueryCache } from '@/lib/query-cache';
import { clearAppLogoCache, setAppLogoVersion, subscribeAppLogoCache } from './logo-cache';
import type { StoreSettings } from './types';

let lastSuccess: number | undefined;
let lastCommit: string | undefined;
let watcher: AbortController | undefined;
const readers = new Set<() => void>();

export function onStoreSynced(refresh: () => void) {
  readers.add(refresh);
  return () => {
    readers.delete(refresh);
  };
}

function invalidateStore() {
  invalidateQueryCache(['/apps', '/websites/engines', '/dashboard', '/overview', 'site-proxy:']);
}

// Bust immutable HTTP logo URLs as well as revoking the in-memory blobs.
let manualRevision = '';
export async function refreshStoreCache() {
  const signal = AbortSignal.timeout(30_000);
  await apiRequest('/apps?refresh=1', { cache: 'no-store', signal });
  invalidateStore();
  manualRevision = '-' + Date.now();
  clearAppLogoCache();
  for (const refresh of readers) refresh();
}

function stopWatching() {
  watcher?.abort();
  watcher = undefined;
}

subscribeAppLogoCache(() => {
  stopWatching();
  lastSuccess = undefined;
  lastCommit = undefined;
});

// The catalog polls every 3s while syncing. Each poll defers this fallback so
// it only takes over when the user leaves the page or the catalog stalls.
export function watchStoreSync(delay = 5000) {
  stopWatching();
  watcher = new AbortController();
  const { signal } = watcher;
  const timer = window.setTimeout(async () => {
    try {
      const settings = await apiRequest<StoreSettings>('/apps/settings', {
        silent: true,
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
      if (signal.aborted) return;
      if (settings.last_sync_status === 'success' && readers.size) {
        // Never wake mounted logos while their owners still render the previous checkout.
        invalidateStore();
        watchStoreSync(35_000);
        for (const refresh of readers) refresh();
        return;
      }
      observeStoreSync(settings);
    } catch {
      if (!signal.aborted) watchStoreSync(15_000);
    }
  }, delay);
  signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
}

export function observeStoreSync(settings: StoreSettings) {
  const { last_sync_success_at: at, last_sync_commit: commit, last_sync_status: status } = settings;
  if (lastSuccess !== undefined && at < lastSuccess) return false;
  const changed = lastSuccess !== undefined && (at !== lastSuccess || commit !== lastCommit);
  // A queued task is not a new checkout. Also recognize a successful automatic
  // sync that began and ended between catalog reads.
  if (status === 'success' && (changed || watcher)) {
    invalidateStore();
    clearAppLogoCache();
  }
  lastSuccess = at;
  lastCommit = commit;
  setAppLogoVersion(`${at}-${commit}${manualRevision}`);
  if (status === 'syncing') watchStoreSync();
  else stopWatching();
  return status !== 'syncing';
}
