import type { MessageKey } from '@/lib/i18n';

export function hostLogLink(service: string, from?: number, until?: number | null) {
  const params = new URLSearchParams({ tab: 'host', service });
  if (from && until && until >= from) {
    params.set('from', String(from));
    params.set('until', String(until));
  }
  return '/logs?' + params;
}

export const priorities = [
  'emerg',
  'alert',
  'crit',
  'error',
  'warning',
  'notice',
  'info',
  'debug',
] as const;
export type LogPriority = (typeof priorities)[number];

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
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
  else if (ua.includes('Mac OS X')) os = 'macOS';
  else if (ua.includes('Linux')) os = 'Linux';

  return os ? `${browser} · ${os}` : browser;
}

export function formatDuration(start: number, end?: number | null): string {
  if (!end || end < start) return '—';
  const secs = end - start;
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return s ? m + 'm ' + s + 's' : m + 'm';
}
