import type { MessageKey, Translate } from '@/lib/i18n';
import type { Channel } from '@/lib/notifications';

export const metrics = {
  panel_login: 'mon.loginMinute',
  login_failure: 'mon.badLoginMinute',
  password_change: 'mon.passwordMinute',
  backup_failure: 'mon.backupMinute',
  cpu: 'mon.cpu',
  memory: 'dash.memory',
  swap: 'mon.swap',
  disk: 'mon.disk',
  disk_inode: 'mon.inodes',
  load1: 'mon.load1',
  load5: 'mon.load5',
  load15: 'mon.load15',
  net_in: 'mon.netIn',
  net_out: 'mon.netOut',
  disk_read: 'mon.diskRead',
  disk_write: 'mon.diskWrite',
  website_5xx: 'mon.siteServerErrors',
  website_error: 'mon.siteErrorRate',
  website_expire: 'mon.siteExpiry',
  cert_expire: 'mon.certExpiry',
  app: 'mon.appHealth',
  container: 'mon.containerHealth',
  service: 'mon.serviceHealth',
  project: 'mon.projectHealth',
  database: 'mon.databaseHealth',
} satisfies Record<string, MessageKey>;
export type Metric = keyof typeof metrics;
export const metricKeys = Object.keys(metrics) as Metric[];
export const operators = { gt: '>', gte: '≥', lt: '<', lte: '≤' };
type Operator = keyof typeof operators;

interface Condition {
  name: string;
  metric: Metric;
  target: string;
  operator: Operator;
  threshold: number;
}

export interface AlertRule extends Condition {
  id: number;
  revision: number;
  silence_revision: number;
  enabled: boolean;
  hits: number;
  clear_hits: number;
  repeat_minutes: number;
  repeat_limit: number;
  channels: Pick<Channel, 'id' | 'revision'>[];
}
interface Silence {
  until: number;
  note?: string;
  actor?: string;
}
export interface RuleRow extends AlertRule {
  silence?: Silence;
  observations: {
    target: string;
    value: number;
    matched: boolean;
    samples: number;
    active: boolean;
    time: number;
  }[];
}

export interface AlertEvent extends Condition {
  id: number;
  value: number;
  extreme: number;
  raised_at: number;
  resolved_at: number | null;
  resolved_value: number | null;
  reason: '' | 'changed' | 'deleted' | 'disabled' | 'restored' | 'recovered' | 'removed' | 'manual';
  missing?: boolean;
  ack_at: number | null;
  ack_by?: string;
  silenced: boolean;
  resume_pending: boolean;
  messages?: number;
  errors?: number;
}

export interface Targets {
  disks: string[];
  interfaces: string[];
  devices: string[];
}

export const rulesPath = '/monitor/thresholds';
export const eventsPath = '/monitor/alerts';

export function newRule(): AlertRule {
  return {
    id: 0,
    revision: 0,
    silence_revision: 0,
    name: '',
    metric: 'cpu',
    target: '',
    operator: 'gte',
    threshold: 90,
    enabled: true,
    hits: 3,
    clear_hits: 3,
    repeat_minutes: 0,
    repeat_limit: 3,
    channels: [],
  };
}

export function targetKind(metric: Metric) {
  if (metric === 'website_5xx' || metric === 'website_error') return 'website';
  if (
    metric === 'database' ||
    metric === 'project' ||
    metric === 'service' ||
    metric === 'container' ||
    metric === 'app' ||
    metric === 'cert_expire' ||
    metric === 'website_expire'
  )
    return metric;
  if (metric === 'disk' || metric === 'disk_inode') return 'disk';
  if (metric === 'disk_read' || metric === 'disk_write') return 'device';
  if (metric === 'net_in' || metric === 'net_out') return 'net';
}

export function healthMetric(metric: Metric) {
  return (
    metric === 'database' ||
    metric === 'project' ||
    metric === 'service' ||
    metric === 'container' ||
    metric === 'app'
  );
}
export function intervalSeconds(metric: Metric) {
  if (metric === 'database' || targetKind(metric) === 'website') return 60;
  if (metric === 'container') return 15;
  return healthMetric(metric) || metric === 'cert_expire' || metric === 'website_expire' ? 30 : 5;
}
export function unit(metric: Metric) {
  if (healthMetric(metric)) return 'up';
  if (
    ['website_5xx', 'panel_login', 'login_failure', 'password_change', 'backup_failure'].includes(
      metric,
    )
  )
    return 'count';
  if (metric === 'cert_expire' || metric === 'website_expire') return 'days';
  if (metric.startsWith('load')) return '';
  const kind = targetKind(metric);
  return kind === 'net' || kind === 'device' ? 'MiB/s' : '%';
}

export function measure(metric: Metric, value: number, t: Translate) {
  if (metric === 'website_5xx') return t('mon.requestCount', { n: value });
  if (unit(metric) === 'count') return String(value);
  if (metric === 'database') return t(value === 1 ? 'mon.connected' : 'mon.disconnected');
  if (healthMetric(metric)) return t(value === 1 ? 'status.running' : 'status.error');
  if (metric === 'cert_expire' || metric === 'website_expire')
    return t('mon.remainingDays', { n: value });
  return String(value) + unit(metric);
}

export function conditionLabel(rule: Condition, t: Translate) {
  if (healthMetric(rule.metric))
    return [t(metrics[rule.metric]), rule.target, t('mon.down')].filter(Boolean).join(' · ');
  return [
    t(metrics[rule.metric]),
    rule.target,
    operators[rule.operator],
    measure(rule.metric, rule.threshold, t),
  ]
    .filter(Boolean)
    .join(' ');
}
