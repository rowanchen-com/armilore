import { domainValues, siteName, siteFolder, SITE_DOMAIN_LIMIT } from '../domain-values';
import { validSiteFolder, validUpstream } from '../site-validation';
import type { MessageKey } from '@/lib/i18n';
import type { Maintenance, Website } from '../types';
import type { FastCgiRuntime } from '@/lib/apps/fastcgi';
import type { EngineBinding } from '../use-site-environment';

export const actions = {
  enable: 'siteBatch.enable',
  disable: 'siteBatch.disable',
  apply: 'web.apply',
  group: 'siteGroup.move',
  php: 'siteBatch.php',
  certificate: 'siteBatch.certificate',
  https: 'web.redirect',
  http: 'siteBatch.http',
  maintenance: 'maint.started',
  resume: 'maint.ended',
  delete: 'siteBatch.delete',
} as const;

export type Action = keyof typeof actions;
export type Kind = 'static' | 'php' | 'proxy';
export type Operation =
  | {
      action: 'create';
      kind: Kind;
      php?: string | null;
      fastcgi_pool?: string;
      group_id: number;
      engine?: EngineBinding;
    }
  | { action: 'group'; group_id: number }
  | {
      action: 'php';
      php: string;
      fastcgi_pool?: string;
      binding?: {
        source: string;
        source_id: number;
        target_id: number;
        reviewed_missing: string[];
      };
    }
  | { action: 'https'; enabled: boolean }
  | { action: 'certificate'; certificate_id: number; fingerprint: string; force_https: boolean }
  | { action: 'maintenance'; maintenance: Maintenance }
  | { action: Exclude<Action, 'php' | 'http' | 'https' | 'maintenance' | 'certificate' | 'group'> };

export function operationTitle(operation: Operation): MessageKey {
  if (operation.action === 'create') return 'siteBatch.create';
  if (operation.action === 'https' && !operation.enabled) return actions.http;
  return actions[operation.action];
}

export interface BatchReport {
  id: number;
  status: string;
  operation: Operation;
  retryable: boolean;
  cancellable: boolean;
  cancelling: boolean;
  rows: {
    id: number | null;
    line: number | null;
    domain: string;
    stage: 'success' | 'failed' | 'pending' | 'running';
    error: string;
    retried_by: number | null;
  }[];
}

export function matchesCategory(site: Website, category: string) {
  switch (category) {
    case 'all':
      return true;
    case 'enabled':
      return site.enabled;
    case 'disabled':
      return !site.enabled;
    case 'maintenance':
      return !!site.spec?.maintenance?.enabled;
    case 'error':
      return site.apply_status === 'error';
    case 'nocert':
      return site.site_type !== 'stream' && !site.spec?.certificate_id;
    case 'deployment':
      return !!site.spec?.deployment_target_key;
    case 'subsite':
      return !!site.spec?.subsite_parent_id;
    case 'php':
      return !site.spec?.subsite_parent_id && (site.site_type === 'php' || !!site.spec?.project);
    default:
      return (
        !site.spec?.project &&
        !site.spec?.deployment_target_key &&
        !site.spec?.subsite_parent_id &&
        site.site_type === category
      );
  }
}

export function issue(site: Website, action: Action): MessageKey | undefined {
  if (
    site.site_type === 'stream' &&
    !['apply', 'enable', 'disable', 'group', 'delete'].includes(action)
  )
    return 'web.httpOnly';
  if (site.custom_config && !['apply', 'enable', 'disable', 'group', 'delete'].includes(action))
    return 'siteBatch.custom';
  if (action === 'php' && site.site_type !== 'php') return 'siteBatch.nonPhp';
  if (action === 'https' && !site.spec?.certificate_id) return 'siteBatch.noCert';
  if ((action === 'maintenance' || action === 'certificate') && !site.enabled)
    return 'common.disabled';
  if (action === 'resume' && !site.spec?.maintenance?.enabled) return 'siteBatch.notMaintained';
}

export function runtimeIssue(site: Website, runtime?: FastCgiRuntime): MessageKey | undefined {
  const problem = issue(site, 'php');
  if (problem || !runtime) return problem;
  const name = site.spec?.fastcgi_pool;
  if (!name) return runtime.ready ? undefined : 'web.runtimeOffline';
  const pool = runtime.pools.find((p) => p.name === name);
  if (!pool?.ready) return 'web.poolMissing';
  if (pool.owner_id !== null && pool.owner_id !== site.id) return 'web.poolTaken';
}

// Preserve source line numbers even when a pasted list has blank lines.
export function parseEntries(value: string, kind: Kind, drafts: ReadonlyMap<string, string[]>) {
  const seen = new Set<string>();
  return value.split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    const parts = line.split('|').map((v) => v.trim());
    const [raw, destination = '', name = '', remark = ''] = parts;
    const domain = siteName(raw);
    const duplicate = seen.has(domain);
    seen.add(domain);
    const values = [raw, ...(duplicate ? [] : (drafts.get(domain) ?? []))];
    const { names, issues } = domainValues(values, 'site');
    const aliases = names.slice(1).filter(Boolean);
    let error: MessageKey | undefined;
    if (
      parts.length > 4 ||
      Array.from(name || domain).length > 100 ||
      Array.from(remark).length > 2000 ||
      values.length > SITE_DOMAIN_LIMIT
    )
      error = 'siteBatch.columns';
    if (!error && (!domain || issues[0])) error = 'siteBatch.domain';
    if (!error && duplicate) error = 'siteBatch.duplicate';
    const rowError = issues.slice(1).find(Boolean);
    if (!error && rowError) error = rowError;
    if (!error && kind === 'proxy' && !validUpstream(destination)) error = 'web.invalidUpstream';
    if (!error && kind !== 'proxy' && !validSiteFolder(destination || siteFolder(domain)))
      error = 'siteBatch.folder';
    return [
      {
        entry: { line: index + 1, domain, aliases, destination, name, remark },
        error,
        values,
        issues,
        duplicate,
      },
    ];
  });
}
