import type { MessageKey, Translate } from '@/lib/i18n';
import type { FastcgiTab, TuneGroupDef, WorkbenchTab } from './tune-schemas';

const upload = new Set([
  'file_uploads',
  'upload_max_filesize',
  'post_max_size',
  'max_file_uploads',
]);
const timeouts = new Set([
  'max_execution_time',
  'max_input_time',
  'default_socket_timeout',
  'request_terminate_timeout',
]);
const sections: [FastcgiTab, MessageKey][] = [
  ['tune', 'apps.fpm.general'],
  ['functions', 'apps.fpm.functions'],
  ['uploads', 'apps.fpm.uploads'],
  ['timeouts', 'apps.fpm.timeouts'],
  ['pool', 'apps.fpm.performance'],
  ['fpm-status', 'apps.fpm.status'],
  ['slow-log', 'apps.fpm.slowLog'],
  ['extensions', 'apps.tab.extensions'],
  ['container', 'apps.fpm.container'],
  ['config', 'apps.fpm.source'],
];

function sectionFor(key: string) {
  if (key === 'disable_functions') return 'functions';
  if (upload.has(key)) return 'uploads';
  if (timeouts.has(key)) return 'timeouts';
  if (key === 'request_slowlog_timeout') return 'slow-log';
  if (key === 'pm' || key.startsWith('pm_') || key.startsWith('tcp_')) return 'pool';
  return 'tune';
}

// Only expose fields from the installed recipe. Older runtimes can have a
// smaller pool schema, no internal status probe, or no TCP pool.
export function fpmSections(
  schema: TuneGroupDef[],
  extensions: boolean,
  monitoring: boolean,
  admin: boolean,
  t: Translate,
) {
  const tabs = new Map<WorkbenchTab, { label: string; groups: TuneGroupDef[] }>();
  for (const [tab, label] of sections) {
    const groups: TuneGroupDef[] = [];
    for (const group of schema) {
      const fields = group.fields.filter(
        ({ key }) =>
          sectionFor(key) === tab || (tab === 'tune' && key === 'default_socket_timeout'),
      );
      if (!fields.length) continue;
      const title =
        group.id === 'general'
          ? t('apps.fpm.general')
          : group.id === 'security'
            ? t('apps.fpm.sessions')
            : group.label;
      groups.push({ ...group, label: title, fields });
    }
    // Keep PHP and pool timeouts together even when the recipe groups them by file.
    if (tab === 'timeouts' && groups.length > 1) {
      const fields = groups.flatMap((group) => group.fields);
      groups.splice(0, groups.length, { id: tab, label: t(label), fields });
    }
    const available =
      tab === 'config' ||
      (tab === 'extensions' && extensions) ||
      (tab === 'container' && admin) ||
      (tab === 'fpm-status' && monitoring) ||
      groups.length > 0;
    if (available) tabs.set(tab, { label: t(label), groups });
  }
  return tabs;
}

export const functionName = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const maxFunctionListLength = 8192;
const positive = new Set([
  'max_file_uploads',
  'max_input_vars',
  'pm_max_children',
  'pm_start_servers',
  'pm_min_spare_servers',
  'pm_max_spare_servers',
  'tcp_max_children',
  'opcache_memory_consumption',
  'opcache_interned_strings_buffer',
  'opcache_max_accelerated_files',
]);
const zeroAllowed = new Set([
  'max_execution_time',
  'max_input_time',
  'default_socket_timeout',
  'pm_max_requests',
  'tcp_max_requests',
  'session_gc_maxlifetime',
  'opcache_revalidate_freq',
]);
const flags = new Set([
  'short_open_tag',
  'display_errors',
  'expose_php',
  'file_uploads',
  'cgi_fix_pathinfo',
]);
const duration = new Set([
  'request_terminate_timeout',
  'request_slowlog_timeout',
  'pm_process_idle_timeout',
  'tcp_idle_timeout',
]);
const maxInt = 2147483647;
const seconds: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
const bytes: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };

// Source edits can leave quoted INI values in otherwise numeric controls.
export function unquote(value: string) {
  return value
    .trim()
    .replace(/^(["'])(.*)\1$/, '$2')
    .trim();
}

function size(value: string) {
  const parts = /^(0|[1-9]\d*)([KMG]?)$/i.exec(value);
  if (!parts || Number(parts[1]) > maxInt) return NaN;
  return Number(parts[1]) * (bytes[parts[2].toUpperCase()] ?? 1);
}

function invalidFormat(key: string, value: string) {
  if (key === 'disable_functions') {
    if (!value) return '';
    const names = value.split(',').map((fn) => fn.trim().toLowerCase());
    return value.length > maxFunctionListLength ||
      names.some((name) => !functionName.test(name)) ||
      new Set(names).size !== names.length
      ? 'exec,shell_exec'
      : '';
  }
  if (flags.has(key) && !['On', 'Off', '1', '0'].includes(value)) return 'On';
  if (key === 'pm' && !['dynamic', 'static', 'ondemand'].includes(value)) return 'dynamic';
  if (value === '-1' && ['max_input_time', 'default_socket_timeout', 'memory_limit'].includes(key))
    return '';
  if (['post_max_size', 'opcache_jit_buffer_size'].includes(key))
    return size(value) >= 0 ? '' : '64M';
  if (['upload_max_filesize', 'memory_limit'].includes(key)) return size(value) > 0 ? '' : '64M';
  if (duration.has(key)) {
    const parts = /^(0|[1-9]\d*)([smhd]?)$/.exec(value);
    const n = parts ? Number(parts[1]) * (seconds[parts[2]] ?? 1) : NaN;
    return n >= (key.endsWith('idle_timeout') ? 1 : 0) && n <= maxInt ? '' : '10s';
  }
  if (positive.has(key) || zeroAllowed.has(key))
    return /^(0|[1-9]\d*)$/.test(value) &&
      Number(value) >= (positive.has(key) ? 1 : 0) &&
      Number(value) <= maxInt
      ? ''
      : '10';
  if (key === 'date_timezone' && !/^[A-Za-z0-9_+/-]{1,128}$/.test(value)) return 'UTC';
  if (key === 'error_reporting' && !/^[A-Z0-9 _~|^&()-]{1,256}$/.test(value)) return 'E_ALL';
  return '';
}

export function fpmIssue(
  values: Record<string, string>,
  changes: [string, string][],
  t: Translate,
) {
  for (const [key, value] of changes) {
    const example = invalidFormat(key, value.trim());
    if (example) return t('apps.fpm.invalidValue', { key, example });
  }
  const changed = new Set(changes.map(([key]) => key));
  if ([...changed].some((key) => upload.has(key))) {
    const post = size(unquote(values.post_max_size || '8M'));
    const file = size(unquote(values.upload_max_filesize || '2M'));
    if (post !== 0 && post < file) return t('apps.fpm.postLimit');
  }
  if (
    unquote(values.pm ?? '') === 'dynamic' &&
    [...changed].some((key) => key === 'pm' || key.startsWith('pm_'))
  ) {
    const min = Number(unquote(values.pm_min_spare_servers ?? ''));
    const max = Number(unquote(values.pm_max_spare_servers ?? ''));
    const start = values.pm_start_servers
      ? Number(unquote(values.pm_start_servers))
      : Math.floor((min + max) / 2);
    if (!(
      min > 0 &&
      min <= start &&
      start <= max &&
      max <= Number(unquote(values.pm_max_children ?? ''))
    ))
      return t('apps.fpm.poolLimits');
  }
  return '';
}
