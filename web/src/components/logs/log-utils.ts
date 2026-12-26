import { useCallback, useEffect, useRef, useState } from 'react';

import { apiRequest, errorMessage } from '@/lib/api';
import type { MessageKey } from '@/lib/i18n';

export const RESOURCE_KEYS: Record<string, MessageKey> = {
  app: 'logs.res.app',
  appstore: 'logs.res.appstore',
  auth: 'logs.res.auth',
  backup: 'logs.res.backup',
  certificate: 'logs.res.certificate',
  container: 'logs.res.container',
  database: 'logs.res.database',
  file: 'logs.res.file',
  files: 'logs.res.file',
  firewall: 'logs.res.firewall',
  logs: 'logs.res.logs',
  mcp: 'logs.res.mcp',
  member: 'logs.res.member',
  monitor: 'logs.res.monitor',
  native_db: 'logs.res.nativeDb',
  native_tune: 'logs.res.nativeTune',
  node: 'logs.res.node',
  panel: 'logs.res.panel',
  php_extension: 'logs.res.phpExtension',
  schedule: 'logs.res.schedule',
  system: 'logs.res.system',
  task: 'logs.res.task',
  token: 'logs.res.token',
  website: 'logs.res.website',
};

export const ACTION_KEYS: Record<string, MessageKey> = {
  apply: 'logs.act.apply',
  clear_access: 'logs.act.clearAccess',
  clear_log: 'logs.act.clearLog',
  clear_operations: 'logs.act.clearOperations',
  clear_system: 'logs.act.clearSystem',
  clear_tasks: 'logs.act.clearTasks',
  clear_website: 'logs.act.clearWebsite',
  confirm: 'logs.act.confirm',
  create: 'logs.act.create',
  create_key: 'logs.act.createKey',
  delete: 'logs.act.delete',
  delete_key: 'logs.act.deleteKey',
  delete_profile: 'logs.act.deleteProfile',
  disable_key: 'logs.act.disableKey',
  download: 'logs.act.download',
  enable_key: 'logs.act.enableKey',
  install: 'logs.act.install',
  kill_process: 'logs.act.killProcess',
  login: 'logs.act.login',
  logs: 'logs.act.viewLogs',
  probe: 'logs.act.probe',
  probe_all: 'logs.act.probeAll',
  quick_apps: 'logs.act.quickApps',
  rebuild: 'logs.act.rebuild',
  reload: 'logs.act.reload',
  restart: 'logs.act.restart',
  restore: 'logs.act.restore',
  revert: 'logs.act.revert',
  root_password: 'logs.act.rootPassword',
  save: 'logs.act.save',
  save_profile: 'logs.act.saveProfile',
  start: 'logs.act.start',
  stop: 'logs.act.stop',
  sync: 'logs.act.sync',
  test_profile: 'logs.act.testProfile',
  thresholds: 'logs.act.thresholds',
  toggle: 'logs.act.toggle',
  uninstall: 'logs.act.uninstall',
  update: 'logs.act.update',
  upgrade: 'logs.act.upgrade',
  verify: 'logs.act.verify',
};

export function formatLocation(loc: string, t: (key: MessageKey) => string): string {
  if (!loc) return '—';
  if (loc === 'Localhost') return t('logs.loc.localhost');
  if (loc === 'LAN') return t('logs.loc.lan');
  return loc;
}

export function summarizeUserAgent(ua: string): string {
  if (!ua) return '—';
  let browser = 'Client';
  if (ua.includes('Edg/')) browser = 'Edge';
  else if (ua.includes('Chrome/')) browser = 'Chrome';
  else if (ua.includes('Firefox/')) browser = 'Firefox';
  else if (ua.includes('Safari/') && !ua.includes('Chrome/')) browser = 'Safari';
  else if (ua.includes('curl/')) browser = 'curl';

  let os = '';
  if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Mac OS X')) os = 'macOS';
  else if (ua.includes('Linux')) os = 'Linux';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';

  return os ? `${browser} · ${os}` : browser;
}

export function formatDuration(start: number, end: number | null): string {
  if (!end || end < start) return '—';
  const secs = end - start;
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

export type LogFetcher = <T>(path: string) => Promise<T>;

export function useLogLoader(
  run: (read: LogFetcher, signal: AbortSignal) => Promise<void>,
  options: { pollMs: number; paused?: boolean },
) {
  const activeRequest = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  const execute = useCallback(
    async (silent: boolean) => {
      if (silent && activeRequest.current) return;
      activeRequest.current?.abort();
      const controller = new AbortController();
      activeRequest.current = controller;
      const read: LogFetcher = async <T,>(path: string) => {
        const data = await apiRequest<T>(path, {
          method: 'GET',
          silent,
          signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        return data;
      };
      try {
        await run(read, controller.signal);
        if (!controller.signal.aborted) setLoadError('');
      } catch (err) {
        if (!controller.signal.aborted) setLoadError(errorMessage(err));
      } finally {
        if (activeRequest.current === controller) activeRequest.current = null;
      }
    },
    [run],
  );

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      if (!active) return;
      setLoading(true);
      try {
        await execute(false);
      } finally {
        if (active) setLoading(false);
      }
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [execute, refreshTick]);

  useEffect(() => {
    if (options.pollMs <= 0) return;
    const id = window.setInterval(() => {
      if (!document.hidden && !options.paused) void execute(true);
    }, options.pollMs);
    return () => window.clearInterval(id);
  }, [options.pollMs, options.paused, execute]);

  const refresh = useCallback(() => setRefreshTick((n) => n + 1), []);

  return { loading, loadError, refresh };
}
