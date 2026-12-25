import { DEFAULT_LOCALE, translate, type Locale } from '@/lib/i18n';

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

let requestLocale: Locale = DEFAULT_LOCALE;

/** Sets the locale sent as `Accept-Language` and used for fallback error text (I18nProvider). */
export function setRequestLocale(locale: Locale): void {
  requestLocale = locale;
}

let unauthorizedHandler: (() => void) | null = null;

/**
 * Registers the callback run when a non-silent request gets a 401, meaning the session ended.
 * AuthProvider uses it to clear the session. Returns a function that removes the callback.
 */
export function onUnauthorized(handler: () => void): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null;
  };
}

/**
 * POST endpoints that answer 401 for a wrong password or code in the request body, not for a
 * missing session. A 401 from them must not sign the user out.
 */
const CREDENTIAL_CHECKS = new Set(['/auth/login', '/auth/password', '/auth/mfa']);

function isCredentialCheck(path: string, method: string | undefined): boolean {
  const route = path.split('?')[0];
  return method?.toUpperCase() === 'POST' && CREDENTIAL_CHECKS.has(route);
}

export class ApiRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

/**
 * Text to show for a failed request or action: the server's message for an `ApiRequestError`,
 * the message of any other `Error`, and a translated fallback for anything else.
 */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return translate(requestLocale, 'common.unknownError');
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
        'Accept-Language': requestLocale,
        ...(headers || {}),
      },
      ...rest,
    });
    if (res.status === 401 && !silent && !isCredentialCheck(path, rest.method)) {
      unauthorizedHandler?.();
    }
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
