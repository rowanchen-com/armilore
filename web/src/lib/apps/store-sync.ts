import { apiRequest } from '@/lib/api';
import { invalidateQueryCache } from '@/lib/query-cache';
import { clearAppLogoCache, setAppLogoVersion, subscribeAppLogoCache } from './logo-cache';
import type { StoreSettings } from './types';

let lastSuccess: number | undefined;
let lastCommit: string | undefined;
let watcher: AbortController | undefined;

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
      if (!signal.aborted) observeStoreSync(settings);
    } catch {
      if (!signal.aborted) watchStoreSync(15_000);
    }
  }, delay);
  signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
}

export function observeStoreSync(settings: StoreSettings) {
  const { last_sync_success_at: at, last_sync_commit: commit, last_sync_status: status } = settings;
  if (lastSuccess !== undefined && at < lastSuccess) return;
  const changed = lastSuccess !== undefined && (at !== lastSuccess || commit !== lastCommit);
  // A queued task is not a new checkout. Also recognize a successful automatic
  // sync that began and ended between catalog reads.
  if (status === 'success' && (changed || watcher)) {
    clearAppLogoCache();
    invalidateQueryCache(['/apps', '/websites/engines', '/dashboard', '/overview', 'site-proxy:']);
  }
  lastSuccess = at;
  lastCommit = commit;
  setAppLogoVersion(`${at}-${commit}`);
  if (status === 'syncing') watchStoreSync();
  else stopWatching();
}
