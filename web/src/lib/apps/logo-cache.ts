import { apiUrl } from '@/lib/api';

// undefined = not requested, null = confirmed missing in this checkout.
const logos = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();
const queued = new Set<string>();
const listeners = new Set<() => void>();
let controller = new AbortController();
let warming = false;
let generation = 0;
let version = '';

export function subscribeAppLogoCache(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function appLogoGeneration() {
  return generation;
}

export function getCachedAppLogo(appId: string) {
  return logos.get(appId);
}

export function markInvalidAppLogo(appId: string, url: string) {
  if (logos.get(appId) !== url) return;
  URL.revokeObjectURL(url);
  logos.set(appId, null);
}

// Version the HTTP cache as well. A dashboard can request logos before the first
// catalog read, in which case let the server validate its ETag once.
export function setAppLogoVersion(value: string) {
  version = value;
}

export function loadAppLogo(
  appId: string,
  priority: 'low' | 'auto' = 'auto',
): Promise<string | null> {
  queued.delete(appId);
  const cached = logos.get(appId);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inFlight.get(appId);
  if (pending) return pending;
  const { signal } = controller;
  const url = apiUrl(
    `/apps/${encodeURIComponent(appId)}/logo?optional=1&v=${encodeURIComponent(version)}`,
  );
  const request = fetch(url, {
    credentials: 'include',
    cache: version ? 'default' : 'no-cache',
    priority,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
    .then(async (response) => {
      if (signal.aborted) return null;
      if (!response.ok || response.status === 204) {
        if (response.status === 404 || response.status === 204) logos.set(appId, null);
        return null;
      }
      const image = await response.blob();
      if (signal.aborted) return null;
      if (!image.size || !image.type.startsWith('image/')) {
        logos.set(appId, null);
        return null;
      }
      const src = URL.createObjectURL(image);
      logos.set(appId, src);
      return src;
    })
    .catch(() => null)
    .finally(() => {
      if (!signal.aborted) inFlight.delete(appId);
    });
  inFlight.set(appId, request);
  return request;
}

function scheduleWarmup() {
  if (warming || !queued.size) return;
  warming = true;
  const { signal } = controller;
  async function run() {
    if (signal.aborted) return;
    const batch = Array.from(queued).slice(0, 3);
    await Promise.all(batch.map((id) => loadAppLogo(id, 'low')));
    if (signal.aborted) return;
    warming = false;
    scheduleWarmup();
  }
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 1500 });
  } else {
    window.setTimeout(run, 100);
  }
}

export function prefetchAppLogos(appIds: readonly string[]) {
  for (const id of appIds) {
    if (id && !logos.has(id) && !inFlight.has(id)) queued.add(id);
  }
  scheduleWarmup();
}

export function clearAppLogoCache() {
  controller.abort();
  controller = new AbortController();
  queued.clear();
  warming = false;
  inFlight.clear();
  for (const url of logos.values()) if (url) URL.revokeObjectURL(url);
  logos.clear();
  version = '';
  generation++;
  for (const listener of listeners) listener();
}
