import { DEFAULT_LOCALE, matchLocale, translate, type Locale, type MessageKey } from '@/lib/i18n';
import { clearQueryCache } from '@/lib/query-cache';
import { beginTopProgress } from '@/lib/top-progress';
import { notifyTaskActivity } from '@/lib/tasks/activity';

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

const initialRequestLocale =
  typeof document === 'undefined'
    ? DEFAULT_LOCALE
    : (matchLocale(document.documentElement.lang) ?? DEFAULT_LOCALE);
let requestLocale: Locale = initialRequestLocale;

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

// Keep the original API detail intact for callers that handle conflicts or retry a request.
// Only these stable panel messages are localized. A service or task can supply its own diagnostic.
const panelErrors = new Map<string, MessageKey>([
  ['authentication required', 'auth.signInAgain'],
  ['session required', 'auth.signInAgain'],
  ['administrator session required', 'auth.signInAgain'],
  ['token name required', 'set.tokenInvalidName'],
  ['invalid token expiration', 'set.tokenInvalidExpiry'],
  ['invalid token sources', 'set.tokenInvalidIps'],
  ['token policy changed', 'set.tokenChanged'],
  ['token not found', 'set.tokenChanged'],
  ['select at least one MCP tool', 'mcp.toolsRequired'],
  ['MCP key missing, expired or owner inactive', 'mcp.keyUnavailable'],
  ['administrator role required', 'auth.adminRequired'],
  ['Linux host access required', 'common.linuxRequired'],
  ['refusing to block the panel or SSH management port', 'fw.managementPort'],
  [
    'IPv4 forwarding requires active firewalld or an independent iptables backend',
    'fw.forwardRequires',
  ],
  ['no editable firewall manager', 'fw.managerUnavailable'],
  ['invalid username or password', 'login.error'],
  ['invalid credentials', 'login.error'],
  ['current password is incorrect', 'set.passwordIncorrect'],
  ['password is incorrect', 'set.passwordIncorrect'],
  ['invalid verification code', 'login.invalidCode'],
  ['MFA enrollment expired', 'factor.expired'],
  ['username already in use', 'set.usernameTaken'],
  ['agent enrollment changed; select the node again', 'agx.unavailable'],
  ['panel installer is busy', 'set.installerBusy'],
  ['panel update is busy', 'set.installerBusy'],
  ['panel update is running', 'set.updateRunning'],
  ['panel update is already running', 'set.updateRunning'],
  ['panel update is already queued', 'set.updateRunning'],
  ['panel listener change pending', 'set.updateRestartRequired'],
  ['panel update has changed', 'set.updateChanged'],
  ['Compose template changed, reload the application', 'apps.templateChanged'],
  ['application catalog is being updated', 'apps.catalogBusy'],
  ['update selection changed', 'apps.updateChanged'],
  ['another task for this application is already running', 'apps.status.busy'],
  ['build module selection changed, review the modules to remove', 'apps.buildModulesChanged'],
  ['another app store synchronization task is already running', 'apps.catalogBusy'],
  ['catalog busy; retry after current tasks finish', 'apps.catalogBusy'],
  ['application or version not found', 'apps.releaseUnavailable'],
  ['Git branch changed, review the new commit', 'project.gitChanged'],
  ['Git is not installed on this host', 'project.gitMissing'],
  ['cannot read this public Git branch', 'project.gitReadFailed'],
  ['could not fetch the Git release', 'project.gitReadFailed'],
  ['release directory already exists', 'project.gitExists'],
  ['invalid repository subdirectory', 'project.invalidFolder'],
  ['repository subdirectory not found', 'project.missingFolder'],
  ['Git links require a prepared local directory', 'project.gitLinks'],
  ['project port is already in use', 'project.portBusy'],
  ['project executable not found', 'project.executable'],
  ['project executable is not a file', 'project.executable'],
  ['project file is not executable', 'project.permission'],
  ['use a separate directory for the new release', 'project.separateDir'],
  ['the launch command still refers to the previous project directory', 'project.oldCommand'],
  ['choose a non-root project account or leave it empty', 'project.invalidUser'],
  ['invalid project account', 'project.invalidUser'],
]);

export function panelErrorKey(message: string) {
  return panelErrors.get(message);
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) {
    const key = panelErrorKey(err.message);
    if (key) return translate(requestLocale, key);
  }
  if (err instanceof DOMException && err.name === 'TimeoutError')
    return translate(requestLocale, 'status.timeout');
  if (err instanceof Error && err.message) return err.message;
  return translate(requestLocale, 'common.unknownError');
}

async function request(
  path: string,
  options: RequestInit & { silent?: boolean; trackProgress?: boolean } = {},
): Promise<Response> {
  const { silent, trackProgress, headers, ...rest } = options;
  const method = (rest.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') clearQueryCache();
  const stopProgress = (trackProgress ?? !silent) ? beginTopProgress() : undefined;
  try {
    const res = await fetch(apiUrl(path), {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Language': requestLocale,
        ...(headers || {}),
      },
      ...rest,
    }).catch((err: unknown) => {
      if (err instanceof TypeError && !rest.signal?.aborted) {
        throw new ApiRequestError(0, translate(requestLocale, 'common.networkError'));
      }
      throw err;
    });
    if (res.ok && method !== 'GET' && method !== 'HEAD') notifyTaskActivity();
    if (res.status === 401 && !silent && !isCredentialCheck(path, rest.method)) {
      clearQueryCache();
      unauthorizedHandler?.();
    }
    return res;
  } finally {
    stopProgress?.();
  }
}

// Use the same session handling as JSON routes. Keep the payload itself
// in the browser's download manager, including any subsequent Range requests.
export function attachmentHeaders(path: string) {
  return request(path, {
    method: 'HEAD',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { silent?: boolean; trackProgress?: boolean } = {},
): Promise<T> {
  // Keep foreground requests visible until response streaming and decoding finish.
  const stop = (options.trackProgress ?? !options.silent) ? beginTopProgress() : undefined;
  try {
    const res = await request(path, { ...options, trackProgress: false });
    const body = await res.text();
    options.signal?.throwIfAborted();
    return decodeResponse<T>(res.status, body);
  } finally {
    stop?.();
  }
}

// Stream progress without treating a partial response or a proxy timeout as success.
export async function apiProgress<T, P>(
  path: string,
  body: unknown,
  signal: AbortSignal,
  onProgress: (progress: P) => void,
): Promise<T> {
  const response = await request(path, { method: 'POST', signal, body: JSON.stringify(body) });
  if (!response.ok) return decodeResponse<T>(response.status, await response.text());
  const contentType = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (!response.body || contentType !== 'application/x-ndjson') {
    throw new ApiRequestError(0, translate(requestLocale, 'common.networkError'));
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  let complete = false;
  let result!: T;
  const consume = (line: string) => {
    if (!line.trim()) return;
    const item = JSON.parse(line) as { progress?: P; status?: number; ok?: boolean };
    if (item.progress !== undefined) onProgress(item.progress);
    else if (item.ok !== undefined) {
      result = decodeResponse<T>(item.status ?? 200, line);
      complete = true;
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        // Proxies and small responses may omit the final newline. Process the
        // buffered record before declaring the stream incomplete.
        consume(pending);
        if (complete) return result;
        throw new ApiRequestError(0, translate(requestLocale, 'common.networkError'));
      }
      const lines = (pending + value).split('\n');
      pending = lines.pop()!;
      for (const line of lines) consume(line);
      if (complete) return result;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function decodeResponse<T>(status: number, text: string): T {
  let payload: { ok?: boolean; data?: T; error?: string } = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiRequestError(status, text || `HTTP ${status}`);
  }
  if (status < 200 || status >= 300 || payload.ok === false) {
    throw new ApiRequestError(status, payload.error || `HTTP ${status}`);
  }
  return payload.data as T;
}

/** XMLHttpRequest exposes bytes sent while the server is still receiving the file. */
export function apiUpload<T>(
  path: string,
  file: Blob,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
): Promise<T> {
  clearQueryCache();
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    // The server times out after 180 s without data. A slow upload can
    // take longer as long as it is still transferring bytes.
    let idle: number | undefined;
    const abort = () => xhr.abort();
    const resetDeadline = () => {
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        reject(new DOMException(translate(requestLocale, 'status.timeout'), 'TimeoutError'));
        xhr.abort();
      }, 200_000);
    };
    xhr.open('POST', apiUrl(path));
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Accept-Language', requestLocale);
    xhr.upload.onprogress = (event) => {
      resetDeadline();
      onProgress(event.loaded);
    };
    xhr.onload = () => {
      if (xhr.status === 401) unauthorizedHandler?.();
      try {
        resolve(decodeResponse<T>(xhr.status, xhr.responseText));
      } catch (err) {
        reject(err);
      }
    };
    xhr.onerror = () =>
      reject(new ApiRequestError(0, translate(requestLocale, 'common.networkError')));
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => {
      window.clearTimeout(idle);
      signal.removeEventListener('abort', abort);
    };
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file);
    resetDeadline();
  });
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
