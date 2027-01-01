import { apiRequest } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { profileTarget, type DbProfile } from '@/lib/databases/profiles';
import { formatUptime } from '@/lib/format';
import type { Translate } from '@/lib/i18n';

interface KeyRow {
  key: string;
  kind: string;
  ttl_ms: number;
  bytes: number | null;
}
export interface ScanPage {
  cursor: string;
  databases: number | null;
  total: number | null;
  server_id: string | null;
  skipped: number;
  keys: KeyRow[];
}
export interface KeyDocument {
  kind: string;
  ttl_ms: number;
  length: number | null;
  protected_fields: boolean;
  value: string | null;
  revision: string | null;
}
type RedisSource = DbProfile | Pick<InstalledAppInstance, 'install_id' | 'name' | 'installed_at'>;
export type Target = { profile: RedisSource; db: number; server_id?: string | null };
export type Change =
  | { action: 'create'; key: string; kind: string; value: string; ttl: number }
  | { action: 'update'; key: string; kind: string; value: string; revision: string }
  | { action: 'rename'; key: string; kind: string; name: string }
  | { action: 'expire'; key: string; kind: string; ttl: number }
  | { action: 'delete'; key: string; kind: string }
  | { action: 'clear'; confirmation: string; total: number };
export type Selection =
  | { action: 'create' }
  | { action: 'update' | 'rename' | 'expire'; row: KeyRow };

function request<T>(
  { profile, db, server_id }: Target,
  path: string,
  operation: unknown,
  signal?: AbortSignal,
) {
  return apiRequest<T>('/databases/ops/keys/' + path, {
    method: 'POST',
    signal,
    body: JSON.stringify({
      target: 'install_id' in profile ? { instance: profile.install_id } : profileTarget(profile),
      created_at: 'install_id' in profile ? profile.installed_at : profile.created_at,
      db,
      server_id,
      operation,
    }),
  });
}

export const scan = (target: Target, cursor: string, pattern: string, signal: AbortSignal) =>
  request<ScanPage>(target, 'scan', { cursor, pattern }, signal);
export const read = (target: Target, key: string, signal: AbortSignal) =>
  request<KeyDocument>(target, 'read', key, signal);
export const mutate = (target: Target, operation: Change) =>
  request<boolean>(target, 'change', operation);

export function remainingTtl(ms: number, elapsed: number) {
  return ms === -1 ? -1 : Math.max(0, ms - elapsed);
}
export function ttlLabel(ms: number, t: Translate) {
  if (ms === -1) return t('kv.permanent');
  if (ms <= 0) return t('kv.expired');
  return ms < 60000 ? Math.ceil(ms / 1000) + ' s' : formatUptime(Math.floor(ms / 1000), t);
}
export function duration(value: string) {
  const n = Number(value);
  return /^\d+$/.test(value) && Number.isInteger(n) && n <= 4294967295 ? n : null;
}
export function validKey(s: string) {
  return s.length > 0 && !/\p{Cc}/u.test(s) && byteCount(s) <= 4096;
}
export function byteCount(s: string) {
  return new TextEncoder().encode(s).length;
}
export const examples = {
  string: '',
  list: '[\n  "value"\n]',
  set: '[\n  "member"\n]',
  hash: '[\n  ["field", "value"]\n]',
  zset: '[\n  ["member", "1"]\n]',
};
export type Kind = keyof typeof examples;
export function prepared(kind: string, text: string) {
  if (kind === 'string') return text;
  try {
    const values: unknown = JSON.parse(text);
    if (!Array.isArray(values) || values.length === 0 || values.length > 512) return null;
    const seen = new Set<string>();
    for (const entry of values) {
      let field: string;
      if (kind === 'hash' || kind === 'zset') {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          entry.some((part) => typeof part !== 'string')
        )
          return null;
        if (
          kind === 'zset' &&
          (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(entry[1]) ||
            !Number.isFinite(Number(entry[1])))
        )
          return null;
        field = entry[0];
      } else {
        if (typeof entry !== 'string') return null;
        field = entry;
      }
      if (kind !== 'list' && seen.has(field)) return null;
      seen.add(field);
    }
    return JSON.stringify(values);
  } catch {
    return null;
  }
}

// Keep token spelling (including 64-bit IDs, escape sequences and repeated
// object keys). Parsing into JS numbers and serializing can silently alter data.
export function formatJson(text: string) {
  if (text.length > 262144) return null;
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g);
  if (!tokens) return null;
  let formatted = '';
  let depth = 0;
  for (const [i, token] of tokens.entries()) {
    if (token === ']' || token === '}') {
      depth--;
      if (!['[', '{'].includes(tokens[i - 1])) formatted += '\n' + '  '.repeat(depth);
    }
    formatted += token;
    if (token === '[' || token === '{') {
      if (++depth > 64) return null;
      if (![']', '}'].includes(tokens[i + 1])) formatted += '\n' + '  '.repeat(depth);
    } else if (token === ',') formatted += '\n' + '  '.repeat(depth);
    else if (token === ':') formatted += ' ';
    if (formatted.length > 2097152) return null;
  }
  return formatted;
}
