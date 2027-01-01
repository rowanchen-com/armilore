/**
 * Lightweight in-memory Stale-While-Revalidate cache for GET API responses.
 * Successful writes evict their related resources. Session and node changes clear all.
 */

interface CacheEntry {
  data: unknown;
  updatedAt: number;
}

const MAX_ENTRIES = 256;
const DEFAULT_TTL_MS = 10 * 60_000;
const store = new Map<string, CacheEntry>();
const listeners = new Set<(prefixes: readonly string[]) => void>();

// A slow pre-mutation response must not populate an entry after it was evicted.
export function cacheWriter(path: string, signal: AbortSignal) {
  let valid = true;
  function invalidate(prefixes: readonly string[]) {
    if (prefixes.some((prefix) => path.startsWith(prefix))) dispose();
  }
  function dispose() {
    valid = false;
    listeners.delete(invalidate);
    signal.removeEventListener('abort', dispose);
  }
  listeners.add(invalidate);
  signal.addEventListener('abort', dispose, { once: true });
  return {
    save(data: unknown) {
      if (valid && !signal.aborted) setCachedResponse(path, data);
    },
    dispose,
  };
}

export function getCachedResponse<T>(path: string, ttlMs = DEFAULT_TTL_MS): T | undefined {
  const entry = store.get(path);
  if (!entry) return undefined;
  if (Date.now() - entry.updatedAt > ttlMs) {
    store.delete(path);
    return undefined;
  }
  return entry.data as T;
}

export function setCachedResponse(path: string, data: unknown): void {
  if (store.size >= MAX_ENTRIES && !store.has(path)) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  store.delete(path);
  store.set(path, { data, updatedAt: Date.now() });
}

export function invalidateQueryCache(prefixes: readonly string[]): void {
  for (const key of store.keys()) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) store.delete(key);
  }
  for (const listener of listeners) listener(prefixes);
}

export function clearQueryCache(): void {
  invalidateQueryCache(['']);
}
