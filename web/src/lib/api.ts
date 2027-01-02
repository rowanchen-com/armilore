import { DEFAULT_LOCALE, matchLocale, translate, type Locale, type MessageKey } from '@/lib/i18n';
import { clearQueryCache, invalidateQueryCache } from '@/lib/query-cache';
import { beginTopProgress } from '@/lib/top-progress';
import { notifyTaskActivity } from '@/lib/tasks/activity';

export function getBasePath(): string {
  const href = document.querySelector('base[href]')?.getAttribute('href');
  if (href == null) {
    // Vite has no injected base tag. Only the legacy dev mount is a prefix.
    return window.location.pathname.split('/')[1] === 'armilore' ? '/armilore' : '';
  }
  try {
    const base = new URL(href, window.location.origin);
    return base.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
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

let unauthorizedHandler: ((silent: boolean) => void) | null = null;

/**
 * Clear session caches on 401. Only foreground requests redirect to sign-in.
 */
export function onUnauthorized(handler: (silent: boolean) => void): () => void {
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
  ['invalid entrance', 'set.entranceReserved'],
  ['invalid panel cache settings', 'set.cache.invalid'],
  ['authentication required', 'auth.signInAgain'],
  ['session required', 'auth.signInAgain'],
  ['administrator session required', 'auth.signInAgain'],
  ['token name required', 'set.tokenInvalidName'],
  ['invalid token expiration', 'set.tokenInvalidExpiry'],
  ['invalid token sources', 'set.tokenInvalidIps'],
  ['invalid system IP', 'set.systemIpInvalid'],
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
  ['invalid Compose template name', 'dk.tpl.invalidName'],
  ['invalid Compose template description', 'dk.tpl.invalidDescription'],
  ['invalid Compose template YAML', 'dk.tpl.invalidYaml'],
  ['Compose template name already exists', 'dk.tpl.duplicate'],
  ['Compose template not found', 'dk.tpl.missing'],
  ['invalid Compose template selection', 'dk.tpl.missing'],
  ['invalid Compose template import', 'dk.tpl.invalidImport'],
  ['invalid Compose template request', 'dk.tpl.invalidImport'],
  ['Compose template operation interrupted', 'common.networkError'],
  ['application catalog is being updated', 'apps.catalogBusy'],
  ['update selection changed', 'apps.updateChanged'],
  ['another task for this application is already running', 'apps.status.busy'],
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
  ['certificate is not currently valid', 'cert.notValid'],
  ['issued certificate outside validity period', 'cert.notValid'],
  ['valid PEM certificate and private key required', 'cert.invalidPem'],
  ['private key supplied in certificate chain', 'cert.keyInChain'],
  ['certificate has no DNS or IP name', 'cert.noSan'],
  ['invalid leaf certificate', 'cert.invalidPem'],
  ['cannot parse certificate dates', 'cert.invalidPem'],
  ['missing certificate date', 'cert.invalidPem'],
  ['missing certificate', 'cert.invalidPem'],
  ['certificate not found', 'cert.notFound'],
  ['invalid certificate ID', 'cert.notFound'],
  ['certificate is in use or does not exist', 'cert.cannotDelete'],
  ['certificate is bound to the panel or websites', 'cert.inUse'],
  ['certificate has an unconfirmed or active ACME order', 'cert.orderBusy'],
  ['certificate fingerprint changed', 'cert.changed'],
  ['certificate changed or no longer exists', 'cert.changed'],
  ['certificate changed during panel deployment', 'cert.changed'],
  ['panel certificate changed, refresh before replacing it', 'cert.changed'],
  ['invalid local certificate path or file', 'cert.pathHint'],
  ['invalid self-signed certificate options', 'cert.invalidSelfSigned'],
  ['invalid certificate description', 'cert.invalidDescription'],
  ['staging certificate cannot be used for the panel', 'cert.stagingPanel'],
  ['provide names for up to 100 sites with 64 aliases each', 'webErr.coverageLimit'],
  ['certificate changed; review the current certificate before deploying', 'siteBatch.changedCert'],
  ['HTTPS requires a certificate', 'cert.required'],
  ['select a certificate to enable HTTPS redirect', 'cert.required'],
  ['HTTPS cannot cover a wildcard top-level domain', 'cert.wildcardTld'],
  ['too many domain bindings', 'webErr.bindingLimit'],
  ['the first domain binding must match the primary domain', 'webErr.bindings'],
  ['domain bindings and aliases disagree', 'webErr.bindings'],
  ['port must be between 1 and 65535', 'apps.portRange'],
  ['domain is required', 'siteBatch.domain'],
  ['domain is too long', 'webErr.domainLength'],
  ['invalid domain label', 'siteBatch.domain'],
  ['domain contains unsupported characters', 'siteBatch.domain'],
  ['invalid website host', 'siteBatch.domain'],
  ['invalid IPv6 address. Enter the port separately', 'webErr.ipv6'],
  ['invalid IPv4 address', 'siteBatch.domain'],
  ['invalid international domain', 'siteBatch.domain'],
  ['expected a DNS name', 'siteBatch.domain'],
  ['too many aliases', 'web.aliasLimit'],
  ['stream name is required', 'webErr.streamName'],
  ['stream name is too long', 'webErr.streamName'],
  ['stream name contains unsupported characters', 'webErr.streamName'],
  ['invalid stream name', 'webErr.streamName'],
  ['stream upstream is required', 'web.invalidStreamUpstreams'],
  ['stream upstream is too long', 'web.invalidStreamUpstreams'],
  ['stream upstream contains unsupported characters', 'web.invalidStreamUpstreams'],
  ['stream upstream must be host:port', 'web.streamUpstreamsHint'],
  ['invalid stream upstream port', 'apps.portRange'],
  ['stream upstream port must be between 1 and 65535', 'apps.portRange'],
  ['invalid stream upstream IPv6 address', 'web.invalidStreamUpstreams'],
  ['invalid stream upstream host', 'web.invalidStreamUpstreams'],
  ['select between 1 and 64 stream ports', 'web.invalidStreamPorts'],
  ['stream ports must be unique values between 1 and 65535', 'web.invalidStreamPorts'],
  ['invalid stream load-balancing algorithm', 'webErr.streamPolicy'],
  ['invalid stream node strategy', 'webErr.streamPolicy'],
  ['stream upstream weight must be positive', 'webErr.streamPolicy'],
  ['stream fail timeout is invalid', 'webErr.streamPolicy'],
  ['stream fail timeout unit is invalid', 'webErr.streamPolicy'],
  ['add between 1 and 64 stream upstreams', 'web.invalidStreamUpstreams'],
  ['enable at least one primary upstream', 'webErr.streamPrimary'],
  ['backup nodes are unavailable with IP hash', 'webErr.streamPrimary'],
  ['stream sites do not use domain aliases', 'webErr.streamHttp'],
  ['stream sites do not use HTTP bindings', 'webErr.streamHttp'],
  ['stream sites do not use HTTP certificates', 'webErr.streamHttp'],
  ['proxy_pass is required', 'web.invalidUpstream'],
  ['proxy_pass is too long', 'web.invalidUpstream'],
  ['proxy_pass must start with http:// or https://', 'web.invalidUpstream'],
  ['proxy_pass has no host', 'web.invalidUpstream'],
  ['proxy_pass contains unsupported characters', 'web.invalidUpstream'],
  ['invalid proxy URL', 'web.invalidUpstream'],
  [
    'choose an HTTP(S) endpoint with a valid host and port and without credentials',
    'web.invalidUpstream',
  ],
  ['site root cannot be empty', 'webErr.root'],
  ['site root contains unsupported characters', 'webErr.root'],
  ['site root must be an absolute path', 'webErr.root'],
  ['site root cannot contain ..', 'webErr.root'],
  ['invalid relative run directory', 'web.invalidRunDir'],
  ['invalid index file name', 'web.invalidIndexes'],
  ['too many proxy rules', 'webErr.proxyLimit'],
  ['manage Access-Control headers in the CORS settings', 'webErr.cors'],
  ['page caching requires a PHP website', 'webErr.phpCache'],
  ['too many trusted proxy addresses', 'webErr.trusted'],
  ['trusted proxies must not include every address', 'webErr.trusted'],
  ['invalid real IP header', 'wb.realIpHeaderRequired'],
  ['website not found', 'webErr.missing'],
  ['site removed before apply', 'webErr.missing'],
  ['site disappeared during apply', 'webErr.missing'],
  ['an enabled IP filter requires at least one address', 'wb.ipRequired'],
  ['trusted proxy addresses are required', 'wb.realIpTrustedRequired'],
  ['invalid custom real IP header', 'wb.realIpHeaderRequired'],
  ['X-Armilore-Cache is reserved for page cache status', 'pageCache.reserved'],
  ['website changed; reopen the form', 'siteReview.conflict'],
  ['website changed; refresh before continuing', 'siteReview.conflict'],
  ['Nginx configuration changed; reopen before writing', 'siteReview.conflict'],
  ['Nginx configuration changed during apply', 'siteReview.conflict'],
  [
    'Nginx configuration has local changes; review in the website workbench first',
    'siteReview.conflict',
  ],
  ['exit maintenance mode before editing or restoring Nginx configuration', 'maint.readOnly'],
  ['missing configuration directory', 'web.engineIncomplete'],
  ['missing web container', 'web.engineIncomplete'],
  ['web container is not running', 'web.engineStopped'],
  ['ACME order changed or is running. Refresh the list.', 'cert.orderBusy'],
  ['order changed or is already running', 'cert.orderBusy'],
  ['DNS account is in use by an active order', 'cert.orderBusy'],
  ['DNS provider is in use by ACME orders or not found', 'acme.inUse'],
  ['ACME account is in use by orders or not found', 'acme.inUse'],
  ['wildcard certificates require dns01 challenge', 'acme.wildcardHint'],
  ['website changed; reopen the editor', 'siteReview.conflict'],
  ['Nginx configuration or enabled link changed; reopen before writing', 'siteReview.conflict'],
  [
    'proposed configuration or certificate changed; review the changes again',
    'siteReview.conflict',
  ],
  ['review the manual Nginx configuration before replacing it', 'siteReview.conflict'],
  ['invalid web server package', 'webErr.engine'],
  ['select an installed web server', 'webErr.engine'],
  ['selected web server changed; reopen the form', 'webErr.engine'],
  ['install a managed web server first', 'web.noEngine'],
  ['start the installed web server first', 'web.engineStopped'],
  ['web container or its configuration is missing', 'web.engineIncomplete'],
  ['web container operation timed out', 'webErr.nginxTimeout'],
  ['web container did not reach expected state', 'web.engineUnknown'],
  ["cannot verify the web server's running state", 'web.engineUnknown'],
  ['missing FastCGI parameters in the web server installation', 'webErr.fastcgi'],
  ['invalid FastCGI pool name', 'webErr.fastcgi'],
  ['FastCGI pool requires a PHP website', 'webErr.fastcgi'],
  ['missing PHP-FPM socket', 'webErr.fastcgi'],
  ['apply the site before deploying a certificate', 'webErr.deploy'],
  [
    'site configuration changed or is disabled. Review it before deploying a certificate',
    'webErr.deploy',
  ],
  ['batch certificate binding requires an enabled managed site', 'webErr.deploy'],
  ['nginx command timed out', 'webErr.nginxTimeout'],
  ['nginx include check timed out', 'webErr.nginxTimeout'],
  ['nginx output unavailable', 'webErr.config'],
  ['cannot verify Nginx includes', 'webErr.config'],
  ['TCP/UDP proxy requires an Armilore-managed Nginx main configuration', 'webErr.streamConfig'],
  [
    'Nginx already has a stream context; add the Armilore stream include inside it',
    'webErr.streamInclude',
  ],
]);

export function panelErrorKey(message: string) {
  return panelErrors.get(message);
}

// Keep parameter matches anchored. Domain names and service output are data.
function websiteError(message: string) {
  const t = (key: MessageKey, params?: Record<string, string>) =>
    translate(requestLocale, key, params);
  if (
    /^(?:website is bound to another installation of |no compatible installed web server for |ambiguous web server installation: )/.test(
      message,
    )
  )
    return t('webErr.engine');
  const proxyPath = /^duplicate proxy rule path: (.+)$/.exec(message);
  if (proxyPath) return t('webErr.proxyPath', { path: proxyPath[1] });
  const siteType = /^unsupported site type: (.+)$/.exec(message);
  if (siteType) return t('webErr.siteType', { name: siteType[1] });
  const uncovered = /^certificate does not cover (.+)$/.exec(message);
  if (uncovered) return t('cert.notCovered', { name: uncovered[1] });
  const owned = /^port (\d+) belongs to the panel$/.exec(message);
  if (owned) return t('webErr.panelPort', { port: owned[1] });
  const used = /^((?:(?:TCP|UDP|TCP\/UDP) )?)port (\d+) is already used by (.+)$/.exec(message);
  if (used) return t('webErr.used', { port: used[1] + used[2], name: used[3] });
  const other =
    /^cannot verify web listeners: (IPv[46]) port (\d+) is in use by another service$/.exec(
      message,
    );
  if (other) return t('webErr.other', { port: other[1] + ' ' + other[2] });
  const unbound = /^web server did not bind (IPv[46] (?:tcp|udp)) port (\d+) after reload$/.exec(
    message,
  );
  if (unbound) return t('webErr.unbound', { port: unbound[1] + ' ' + unbound[2] });
  const protocol = /^port (\d+) requires (HTTPS?)$/.exec(message);
  if (protocol) return t('webErr.protocol', { port: protocol[1], protocol: protocol[2] });
  const mixed = /^port (\d+) cannot serve both HTTP and HTTPS$/.exec(message);
  if (mixed) return t('webErr.mixed', { port: mixed[1] });
  const conflict = /^port (\d+) uses a different protocol on (.+)$/.exec(message);
  if (conflict) return t('webErr.conflict', { port: conflict[1], name: conflict[2] });
  const defaultSite = /^port (\d+) already has a default site: (.+)$/.exec(message);
  if (defaultSite) return t('webErr.defaultSite', { port: defaultSite[1], name: defaultSite[2] });
  const bind = /^bind an HTTPS port for (.+) before forcing HTTPS$/.exec(message);
  if (bind) return t('webErr.bindFirst', { host: bind[1] });
  const duplicate = /^duplicate domain and port: (.+)$/.exec(message);
  if (duplicate) return t('webErr.duplicate', { pair: duplicate[1] });
  const alias = /^duplicate domain: (.+)$/.exec(message);
  if (alias) return t('web.aliasDuplicate') + ' · ' + alias[1];
  const direct = /^(.+) loaded directly\. Include sites-enabled only$/.exec(message);
  if (direct) return t('webErr.direct', { path: direct[1] });
  const unloaded = /^Nginx no longer loads (.+)$/.exec(message);
  if (unloaded) return t('webErr.notLoaded', { path: unloaded[1] });
  const loaded = /^disabled site remains loaded: (.+)$/.exec(message);
  if (loaded) return t('webErr.stillLoaded', { path: loaded[1] });
  if (message.startsWith('cannot verify web listeners: ')) return t('webErr.listener');
  if (message.startsWith('cannot read Nginx configuration: ')) return t('webErr.config');
  if (message.startsWith('invalid web configuration: ')) return t('web.engineIncomplete');
  if (message.startsWith('failed to start nginx: ')) return t('webErr.start');
  if (/^site directory (?:cannot be a symlink|is not a directory): /.test(message))
    return t('webErr.root');
  if (
    /; (?:(?:site credentials |companion file )?rollback failed|restored configuration rejected|cannot reload restored configuration): /.test(
      message,
    )
  )
    return t('webErr.rollback');
  if (/^(?:nginx|openresty): /i.test(message)) return t('webErr.nginxFailed');
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error || typeof err === 'string') {
    const message = typeof err === 'string' ? err : err.message;
    const key = panelErrorKey(message);
    if (key) return translate(requestLocale, key);
    const localized = websiteError(message);
    if (localized) return localized;
    if (typeof err === 'string' && err) return err;
  }
  if (err instanceof DOMException && err.name === 'TimeoutError')
    return translate(requestLocale, 'status.timeout');
  if (err instanceof Error && err.message) return err.message;
  return translate(requestLocale, 'common.unknownError');
}

const dashboard = ['/dashboard', '/overview'];
const databases = ['/databases', '/database-profiles'];
const services = ['/toolbox', '/system', '/terminal', 'site-proxy:'];
const monitored = ['/monitor', '/alerts', '/notifications'];
const backups = [
  '/backups',
  '/backup-targets',
  '/backup-records',
  '/config-snapshots',
  '/schedules',
];
const certificates = ['/certificates', '/acme', '/websites', '/panel/cert', ...dashboard];
const runtimeResources = [
  '/apps/installed',
  '/apps/host-limits',
  '/websites/engines',
  '/websites/php-runtimes',
  '/containers',
  'docker:',
  'site-proxy:',
  ...dashboard,
];
const related = new Map<string, readonly string[]>([
  ['websites', ['/websites', '/certificates', ...dashboard, 'site-proxy:']],
  ['certificates', certificates],
  ['acme', certificates],
  ['apps', ['/apps', ...runtimeResources, ...databases]],
  ['containers', runtimeResources],
  ['databases', [...databases, ...dashboard]],
  ['database-profiles', [...databases, ...dashboard]],
  ['firewall', ['/firewall', ...dashboard]],
  ['backups', backups],
  ['backup-records', backups],
  ['backup-targets', backups],
  ['config-snapshots', backups],
  ['monitor', monitored],
  ['alerts', monitored],
  ['notifications', monitored],
  ['toolbox', services],
  ['system', services],
  ['terminal', services],
  ['dashboard', dashboard],
]);

// These endpoints accept query criteria in the body. Polling them must not
// evict the page showing the results or wake up the task center.
const readOnlyPosts = new Set([
  '/websites/review',
  '/websites/batches/review',
  '/containers/stats',
  '/containers/images/load/plan',
  '/files/preview/find',
  '/files/search',
  '/files/fetch-url/info',
  '/schedules/preview',
  '/backup-records/directory-plan',
  '/databases/ops/inventory',
  '/databases/ops/diagnostics',
  '/databases/ops/slow-queries',
  '/databases/ops/keys/scan',
  '/databases/ops/keys/read',
  '/databases/ops/copy/plan',
  '/databases/ops/import/plan',
]);

function afterWrite(path: string, method = 'POST') {
  if (method === 'POST') {
    const route = path.split('?', 1)[0];
    if (
      readOnlyPosts.has(route) ||
      /^\/certificates\/\d+\/coverage$/.test(route) ||
      /^\/websites\/\d+\/redirects\/check$/.test(route) ||
      /^\/backup-records\/\d+\/instance-plan$/.test(route)
    )
      return;
  }
  const segment = path.match(/^\/?([^/?#]+)/)?.[1];
  if (path === '/panel/access') invalidateQueryCache(['/panel', '/apps/host-limits', ...dashboard]);
  else if (path === '/panel/cert') invalidateQueryCache([...certificates, '/panel']);
  else if (path.startsWith('/websites/engines/')) invalidateQueryCache(runtimeResources);
  else if (segment) invalidateQueryCache(related.get(segment) ?? ['/' + segment]);
  notifyTaskActivity();
}

async function request(
  path: string,
  options: RequestInit & { silent?: boolean } = {},
): Promise<Response> {
  const { silent, headers, ...rest } = options;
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
  if (res.status === 401 && !isCredentialCheck(path, rest.method)) {
    clearQueryCache();
    unauthorizedHandler?.(!!silent);
  }
  return res;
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

export async function postAttachment(path: string): Promise<Response> {
  const response = await request(path, {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) return decodeResponse<never>(response.status, await response.text());
  return response;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & {
    silent?: boolean;
    trackProgress?: boolean;
    /** Resource modified by an RPC, or null for a read transported via POST. */
    writeTarget?: string | null;
  } = {},
): Promise<T> {
  // Progress is opt-in for primary page loads. Local requests still handle session expiry.
  const { trackProgress, writeTarget = path, ...init } = options;
  const stop = trackProgress && !init.silent ? beginTopProgress() : undefined;
  try {
    const res = await request(path, init);
    const body = await res.text();
    init.signal?.throwIfAborted();
    const result = decodeResponse<T>(res.status, body);
    const method = init.method?.toUpperCase();
    if (writeTarget && method && method !== 'GET' && method !== 'HEAD') {
      afterWrite(writeTarget, method);
    }
    return result;
  } finally {
    stop?.(init.signal?.aborted);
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
      afterWrite(path);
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
      if (xhr.status === 401) {
        clearQueryCache();
        unauthorizedHandler?.(false);
      }
      try {
        const data = decodeResponse<T>(xhr.status, xhr.responseText);
        afterWrite(path);
        resolve(data);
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
