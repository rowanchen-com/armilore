/**
 * Lightweight in-memory Stale-While-Revalidate cache for GET API responses.
 * Eliminates blank spinners when navigating between pages; cleared immediately
 * on any mutating request (POST/PUT/DELETE), manual refresh, or logout.
 */

interface CacheEntry {
  data: unknown;
  updatedAt: number;
}

const MAX_ENTRIES = 120;
const DEFAULT_TTL_MS = 60_000;
const store = new Map<string, CacheEntry>();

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
  store.set(path, { data, updatedAt: Date.now() });
}

export function clearQueryCache(): void {
  store.clear();
}
