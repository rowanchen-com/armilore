import type { PageCache } from './types';

export const cacheFields = [
  { key: 'ttl_seconds', label: 'pageCache.ttl', min: 1, max: 3600 },
  { key: 'max_size_mb', label: 'pageCache.size', min: 16, max: 1024 },
] as const;

export function pageCache(saved?: PageCache): PageCache {
  return {
    enabled: saved?.enabled ?? false,
    ttl_seconds: saved?.ttl_seconds ?? 60,
    max_size_mb: saved?.max_size_mb ?? 128,
    paths: saved?.paths ?? ['/'],
  };
}

export function publicPaths(value: PageCache) {
  return value.paths.map((path) => path.trim()).filter(Boolean);
}

export function cacheError(value: PageCache) {
  if (
    cacheFields.some(
      ({ key, min, max }) => !Number.isInteger(value[key]) || value[key] < min || value[key] > max,
    )
  )
    return 'pageCache.range';
  const paths = publicPaths(value);
  if (
    !paths.length ||
    paths.length > 32 ||
    new Set(paths).size !== paths.length ||
    paths.some(
      (path) =>
        path.length > 240 ||
        (path !== '/' &&
          !/^\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\/?$/.test(path)),
    )
  )
    return 'pageCache.invalid';
}
