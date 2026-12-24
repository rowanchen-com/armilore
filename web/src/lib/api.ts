export function getBasePath(): string {
  const baseEl = document.querySelector('base');
  if (baseEl) {
    try {
      const url = new URL(baseEl.href, window.location.origin);
      const cleaned = url.pathname.replace(/\/+$/, '');
      if (cleaned) return cleaned;
    } catch {
      // fall through
    }
  }
  const seg = window.location.pathname.split('/').filter(Boolean)[0];
  return seg ? `/${seg}` : '/armilore';
}

export function apiUrl(path: string): string {
  const base = getBasePath();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${base}/api/v1${normalized}`;
}

export function wsUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${apiUrl(path)}`;
}

// Global request activity tracker for smooth 160ms-debounced slow-network indicator
type Listener = (pending: number) => void;
let pendingCount = 0;
const listeners = new Set<Listener>();

function notifyPending() {
  for (const fn of listeners) fn(pendingCount);
}

export function subscribePending(fn: Listener): () => void {
  listeners.add(fn);
  fn(pendingCount);
  return () => listeners.delete(fn);
}

export class ApiRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { silent?: boolean } = {},
): Promise<T> {
  const { silent, headers, ...rest } = options;
  if (!silent) {
    pendingCount += 1;
    notifyPending();
  }
  try {
    const res = await fetch(apiUrl(path), {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(headers || {}),
      },
      ...rest,
    });
    const text = await res.text();
    let payload: { ok?: boolean; data?: T; error?: string } = {};
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      throw new ApiRequestError(res.status, text || `HTTP ${res.status}`);
    }
    if (!res.ok || payload.ok === false) {
      throw new ApiRequestError(res.status, payload.error || `HTTP ${res.status}`);
    }
    return payload.data as T;
  } finally {
    if (!silent) {
      pendingCount = Math.max(0, pendingCount - 1);
      notifyPending();
    }
  }
}

export const api = {
  get: <T>(path: string, silent = false) => apiRequest<T>(path, { method: 'GET', silent }),
  post: <T>(path: string, body?: unknown, silent = false) =>
    apiRequest<T>(path, {
      method: 'POST',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      silent,
    }),
  put: <T>(path: string, body?: unknown, silent = false) =>
    apiRequest<T>(path, {
      method: 'PUT',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      silent,
    }),
  delete: <T>(path: string, silent = false) => apiRequest<T>(path, { method: 'DELETE', silent }),
};
