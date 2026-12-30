import type { MessageKey } from '@/lib/i18n';

export const ruleKinds = {
  domain: 'redir.domain',
  path: 'redir.path',
  directory: 'redir.directory',
  '404': 'redir.missing',
} as const;

export interface SiteRedirect {
  name: string;
  kind: keyof typeof ruleKinds;
  enabled: boolean;
  code: 301 | 302 | 307 | 308;
  domains: string[];
  path: string;
  target: string;
  preserve: 'none' | 'query' | 'uri';
  intercept: boolean;
}

export function newRedirect(kind: SiteRedirect['kind'] = 'path'): SiteRedirect {
  return {
    kind,
    enabled: true,
    name: '',
    code: 302,
    domains: [],
    path: '',
    target: '',
    preserve: kind === 'domain' || kind === 'directory' ? 'uri' : 'none',
    intercept: false,
  };
}

export function boundNames(primary: string, aliases: string[]) {
  return [
    ...new Set([primary, ...aliases].map((s) => s.trim().replace(/[.]+$/, '').toLowerCase())),
  ];
}

export function redirectErrors(rules: SiteRedirect[], bound: string[]) {
  const used = new Set<string>();
  return rules.map((rule): MessageKey | undefined => {
    const { kind, enabled, domains, preserve } = rule;
    const target = rule.target.trim();
    const path = rule.path.trim();
    if (
      kind === 'domain' &&
      (!domains.length || (enabled && domains.some((host) => !bound.includes(host))))
    )
      return 'redir.bound';
    if (kind === 'path' || kind === 'directory') {
      if (
        !/^\/[A-Za-z0-9_./~-]*$/.test(path) ||
        path.includes('//') ||
        path.includes('/.') ||
        (kind === 'directory' && path === '/')
      )
        return 'redir.invalidPath';
    }
    const local = target.startsWith('/') && !target.startsWith('//');
    if (
      !target ||
      (kind === 'domain' && local) ||
      (!local && !/^https?:\/\/[^/]/.test(target)) ||
      !/^[A-Za-z0-9/._~:+,@!?=&%()[\]-]+$/.test(target) ||
      /%(?![\da-fA-F]{2})/.test(target)
    )
      return 'redir.invalidTarget';
    if (preserve !== 'none' && target.includes('?')) return 'redir.queryConflict';
    if (!enabled) return;
    const sources =
      kind === 'domain' ? domains : [kind === 'directory' ? path.replace(/\/$/, '') : path];
    for (const source of sources) {
      const key = kind + ':' + source;
      if (used.has(key)) return 'redir.duplicate';
      used.add(key);
    }
  });
}
