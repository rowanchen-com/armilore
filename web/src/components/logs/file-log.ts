import type { PollFetcher } from '@/hooks/use-polling';

export type LogKind = 'system' | 'access' | 'error';

interface Tail {
  lines: string[];
  size: number;
  truncated: boolean;
  revision: string | null;
}

interface SystemLog extends Tail {
  file: string;
  files?: { name: string; size: number }[];
}

interface WebsiteLog extends Tail {
  site_id: number;
  path: string;
  sites?: {
    id: number;
    domain: string;
    access_size: number;
    error_size: number;
  }[];
}

interface Choice {
  value: string;
  label: string;
  size: number;
  global?: boolean;
}

export interface LogView extends Tail {
  value: string;
  path: string;
  choices?: Choice[];
}

export interface LogQuery {
  kind: LogKind;
  value: string;
  filter: string;
  limit: number;
}

export async function readFileLog(
  read: PollFetcher,
  { kind, value: target, filter: search, limit }: LogQuery,
  single: boolean,
  previous?: Pick<LogView, 'value' | 'revision'>,
): Promise<LogView | null> {
  const params = new URLSearchParams({ tail: String(limit) });
  if (search) params.set('search', search);
  if (previous?.revision) params.set('revision', previous.revision);
  if (kind === 'system') {
    if (target) params.set('file', target);
    else if (previous?.value) params.set('current', previous.value);
    const page = await read<SystemLog | null>('/logs/system?' + params);
    if (!page) return null;
    const { file, files, ...tail } = page;
    return {
      ...tail,
      value: file,
      path: file,
      choices: files?.map(({ name, size }) => ({ value: name, label: name, size })),
    };
  }

  let route = '/logs/websites';
  if (single && /^-?[1-9]\d*$/.test(target)) {
    route = '/websites/' + target + '/logs/' + kind;
  } else {
    params.set('kind', kind);
    if (target) params.set('site_id', target);
  }
  const page = await read<WebsiteLog | null>(route + '?' + params);
  if (!page) return null;
  const { site_id, sites, ...tail } = page;
  return {
    ...tail,
    value: site_id ? String(site_id) : '',
    choices: sites?.map((site) => ({
      value: String(site.id),
      label: site.domain,
      global: site.id < 0,
      size: kind === 'access' ? site.access_size : site.error_size,
    })),
  };
}

export function logRoute(kind: LogKind, value: string, download = false) {
  const route = kind === 'system' ? '/logs/system' : '/logs/websites';
  const params: Record<string, string> =
    kind === 'system' ? { file: value } : { site_id: value, kind };
  return route + (download ? '/download?' : '?') + new URLSearchParams(params);
}
