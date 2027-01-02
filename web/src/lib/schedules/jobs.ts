import type { StorageTarget } from '@/lib/backup-storage';
import { browserZone } from '@/lib/format';
import type { Notice } from '@/lib/notifications';
import type { Translate } from '@/lib/i18n';
import { api } from '@/lib/api';
import type { InstanceSource } from '@/lib/databases/instance';
import type { Connection } from '@/lib/databases/profiles';

export interface WebsiteDatabase {
  profile: string;
  name: string;
  expected: Connection;
  created_at: number;
}

export interface InstanceSelection {
  source: InstanceSource;
  all: boolean;
  names: string[];
}

export interface DatabaseSelection {
  profile: string;
  expected: Connection;
  all: boolean;
  names: string[];
}

export const requestMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export interface HttpCall {
  method: (typeof requestMethods)[number];
  url: string;
  headers: { name: string; value: string }[];
  body: string;
  expect: string;
  follow: boolean;
  timeout: number;
  retries: number;
}

export const emptyCall = (): HttpCall => ({
  method: 'GET',
  url: '',
  headers: [],
  body: '',
  expect: '',
  follow: false,
  timeout: 20,
  retries: 0,
});

export type TimingError = { kind: 'zone' | 'count' } | { kind: 'rule'; rule: number };

export function timingMessage(t: Translate, issue: TimingError) {
  if (issue.kind === 'rule') return t('jobs.ruleError', { number: issue.rule });
  return t(issue.kind === 'count' ? 'jobs.ruleLimit' : 'jobs.zoneError');
}

export interface ScheduleItem {
  id?: number;
  name: string;
  expression: string;
  timezone: string;
  timing_error?: TimingError | null;
  notice?: Notice | null;
  notice_errors?: number;
  action: JobAction;
  enabled: boolean;
  retain: number;
  local_retain?: number;
  target?: string;
  backup_scope?: string;
  http_requests?: HttpCall[];
  script?: string;
  directory_excludes?: string;
  directory_identity?: string;
  database_name?: string;
  whole_instance?: boolean;
  database_targets?: DatabaseSelection[] | null;
  instance_database?: InstanceSelection | null;
  instance_changed?: boolean;
  website_id?: number;
  website_missing?: boolean;
  website_database?: WebsiteDatabase | null;
  include_site_databases?: boolean;
  website_database_changed?: boolean;
  install_id?: number;
  app_missing?: boolean;
  project_revision?: string;
  selection?: {
    website_ids: number[];
    website_group_ids: number[];
    labels?: string[];
    missing?: number;
  } | null;
  expected?: Connection;
  storage_id?: number;
  mirrors?: number[];
  retries?: number;
  next?: number;
  last_run?: number;
  last_status?: string;
  revision?: number;
  last_id?: number;
}

/** Job actions the editor offers; each has a `jobs.<action>` label. */
export const JOB_ACTIONS = [
  'backup',
  'object_backup',
  'verify',
  'http',
  'shell',
  'log_cleanup',
  'cert_renew',
] as const;
export type JobAction = (typeof JOB_ACTIONS)[number];

export const newJob = (): ScheduleItem => ({
  name: '',
  expression: '0 3 * * *',
  timezone: browserZone(),
  action: 'backup',
  retain: 0,
  enabled: true,
});

export function siteBackupJob(ids: number[], group?: number): ScheduleItem {
  return {
    ...newJob(),
    action: 'object_backup',
    backup_scope: 'websites',
    target: 'selection',
    selection: { website_ids: ids, website_group_ids: group ? [group] : [] },
  };
}

export async function saveSchedule(row: ScheduleItem, targets: readonly StorageTarget[]) {
  const { id, name, expression, action, enabled, retain, target, storage_id, backup_scope } = row;
  const destination =
    action === 'object_backup' && storage_id
      ? targets.find((item) => item.id === storage_id)
      : undefined;
  const selection = backup_scope === 'websites' && target === 'selection' ? row.selection : null;
  const linked =
    action === 'object_backup' && backup_scope === 'website' ? row.website_database : undefined;
  await api.post('/schedules', {
    website_database: linked,
    storage_revision: destination?.revision ?? 0,
    mirrors: destination
      ? (row.mirrors ?? []).map((id) => [id, targets.find((t) => t.id === id)?.revision ?? -1])
      : [],
    retries: destination ? (row.retries ?? 0) : 0,
    include_site_databases:
      action === 'object_backup' && backup_scope === 'websites' && !!row.include_site_databases,
    id,
    revision: row.revision,
    timezone: row.timezone,
    notice:
      row.notice && row.notice.mode !== 'off'
        ? {
            mode: row.notice.mode,
            channel_id: row.notice.channel_id,
            revision: row.notice.revision,
            threshold: row.notice.threshold,
          }
        : { mode: 'off' },
    name,
    expression,
    action,
    enabled,
    retain,
    local_retain:
      action === 'object_backup' && (storage_id ?? 0) > 0 ? (row.local_retain ?? -1) : -1,
    project_revision:
      action === 'object_backup' && (backup_scope === 'app' || backup_scope === 'compose')
        ? (row.project_revision ?? '')
        : '',
    script: action === 'shell' ? row.script : undefined,
    http_requests:
      action === 'http'
        ? row.http_requests?.map((call) =>
            call.method === 'HEAD'
              ? { ...call, body: '', expect: '' }
              : call.method === 'GET'
                ? { ...call, body: '' }
                : call,
          )
        : undefined,
    ...(action === 'object_backup'
      ? {
          target,
          whole_instance: backup_scope === 'database' && !!row.whole_instance,
          instance_database:
            backup_scope === 'databases' && target === 'instance' && row.instance_database
              ? {
                  ...row.instance_database,
                  names: row.instance_database.all ? [] : row.instance_database.names,
                }
              : undefined,
          database_targets:
            backup_scope === 'databases' && target === 'selection'
              ? row.database_targets?.map((item) => (item.all ? { ...item, names: [] } : item))
              : undefined,
          website_ids: selection?.website_ids,
          website_group_ids: selection?.website_group_ids,
          expected: backup_scope === 'database' ? row.expected : undefined,
          install_id: backup_scope === 'app' ? (row.install_id ?? 0) : 0,
          website_id: backup_scope === 'website' ? (row.website_id ?? 0) : 0,
          database_name: backup_scope === 'database' ? row.database_name?.trim() || '' : '',
          storage_id: storage_id ?? 0,
          backup_scope: backup_scope || 'panel',
          directory_excludes: backup_scope === 'directory' ? row.directory_excludes : undefined,
          directory_identity: backup_scope === 'directory' ? row.directory_identity : undefined,
        }
      : {}),
  });
}
