import { profileTarget, type DbProfile } from './profiles';
export type SqlConnection =
  | { profile: DbProfile }
  | { instance: number; engine: 'postgres' | 'mysql' };
export function sqlTarget(props: SqlConnection) {
  const postgres = ('profile' in props ? props.profile.engine : props.engine) === 'postgres';
  const target =
    'profile' in props
      ? {
          profile: {
            ...profileTarget(props.profile),
            expected_created_at: props.profile.created_at,
          },
        }
      : { instance: props.instance };
  return { postgres, target };
}

export interface Session {
  revision: string | null;
  id: number;
  username: string | null;
  peer: string | null;
  db: string | null;
  state: string | null;
  wait: string | null;
  seconds: number | null;
  blockers: string | null;
  transaction: number | null;
}
export type TableOperation =
  | 'count'
  | 'analyze'
  | 'optimize'
  | 'repair'
  | 'vacuum'
  | 'vacuum_full'
  | 'repack';
export interface MaintenancePlan {
  database: string;
  operation: TableOperation;
  confirmation: string;
  tables: { name: string; namespace: string; engine: string; revision: string }[];
}
export interface Relation {
  revision: string | null;
  operations: TableOperation[];
  collation: string | null;
  dead: number | null;
  last_vacuum: number | null;
  last_analyze: number | null;
  name: string;
  namespace: string;
  engine: string;
  estimated: number | null;
  bytes: number;
  indexes: number;
}
interface Statement {
  fingerprint: string;
  operation: string | null;
  db: string | null;
  calls: number;
  mean_ms: number;
  max_ms: number;
  total_ms: number;
}
interface SlowEvent {
  started: number | null;
  duration_ms: number;
  lock_ms: number;
  examined: number;
  sent: number;
}
type Page<T> = { rows: T[]; total: number; page_size: number; summary: number | null };
type LogSettings = { threshold_ms: number; enabled: number; output: string | null };
export type Report =
  | ({ view: 'sessions' } & Page<Session>)
  | ({ view: 'tables' } & Page<Relation>)
  | {
      view: 'statements';
      rows: Statement[];
      settings: LogSettings;
      unavailable?: 'extension' | 'stats';
      error?: string;
    }
  | {
      view: 'slow_log';
      rows: SlowEvent[];
      settings: LogSettings;
      source?: 'file' | 'table';
      unavailable?: 'table';
    };

export function seconds(n: number | null) {
  if (n == null) return '—';
  if (n < 60) return Math.max(n, 0) + ' s';
  return (
    (n >= 3600 ? Math.floor(n / 3600) + ' h ' : '') +
    Math.floor((n % 3600) / 60) +
    ' min ' +
    (n % 60) +
    ' s'
  );
}
export function latency(ms: number) {
  if (ms >= 60000) return seconds(Math.floor(ms / 1000));
  if (ms >= 1000) return +(ms / 1000).toFixed(2) + ' s';
  if (ms > 0 && ms < 0.01) return '<0.01 ms';
  return +ms.toFixed(2) + ' ms';
}
