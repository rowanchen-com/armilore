/**
 * Shared route chunk loader & prefetcher.
 * Hovering a navigation item or sitting idle after login warms route + vendor chunks
 * so clicking any page (including Terminal / xterm and Monitor / ECharts) is instant.
 */

const loaders: Record<string, () => Promise<unknown>> = {
  '/': () => import('@/pages/dashboard-page'),
  '/monitor': () => import('@/pages/monitor-page'),
  '/apps': () => import('@/pages/apps-page'),
  '/websites': () => import('@/pages/websites-page'),
  '/runtimes': () => import('@/pages/runtimes-page'),
  '/certificates': () => import('@/pages/certificates-page'),
  '/databases': () => import('@/pages/databases-page'),
  '/containers': () => import('@/pages/containers-page'),
  '/files': () => import('@/pages/files-page'),
  '/terminal': () => import('@/pages/terminal-page'),
  '/schedules': () => import('@/pages/schedules-page'),
  '/firewall': () => import('@/pages/firewall-page'),
  '/system': () => import('@/pages/system-page'),
  '/nodes': () => import('@/pages/nodes-page'),
  '/backups': () => import('@/pages/backups-page'),
  '/tasks': () => import('@/pages/tasks-page'),
  '/logs': () => import('@/pages/logs-page'),
  '/mcp': () => import('@/pages/mcp-page'),
  '/settings': () => import('@/pages/settings-page'),
};

const loaded = new Set<string>();

function normalizeRoute(path: string): string {
  const clean = path.split(/[?#]/, 1)[0].replace(/\/+$/, '');
  return clean || '/';
}

export function preloadRoute(path: string): void {
  const key = normalizeRoute(path);
  if (loaded.has(key)) return;
  const load = loaders[key];
  if (!load) return;
  loaded.add(key);
  void load().catch(() => {
    loaded.delete(key);
  });
}

let idleStarted = false;

/** Warm high-frequency panel routes quietly during browser idle slices. */
export function startIdleRoutePrefetch(isAdmin: boolean): void {
  if (idleStarted) return;
  idleStarted = true;
  const queue = isAdmin
    ? [
        '/apps',
        '/websites',
        '/runtimes',
        '/certificates',
        '/files',
        '/terminal',
        '/containers',
        '/databases',
        '/monitor',
        '/firewall',
        '/system',
        '/schedules',
        '/backups',
        '/logs',
        '/settings',
        '/nodes',
        '/tasks',
        '/mcp',
      ]
    : ['/apps', '/websites', '/certificates', '/monitor', '/system', '/settings'];

  let index = 0;
  const schedule = (fn: () => void) => {
    const ric = (
      window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    if (ric) {
      ric(fn, { timeout: 2500 });
    } else {
      globalThis.setTimeout(fn, 350);
    }
  };

  function nextBatch() {
    const batch = queue.slice(index, index + 2);
    index += 2;
    for (const path of batch) preloadRoute(path);
    if (index < queue.length) {
      window.setTimeout(() => schedule(nextBatch), 220);
    }
  }

  window.setTimeout(() => schedule(nextBatch), 500);
}
