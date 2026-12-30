import { api } from '@/lib/api';
import { formatAddress } from '@/lib/format';

export const engines = {
  postgres: { name: 'PostgreSQL', port: 5432, username: 'postgres' },
  mysql: { name: 'MySQL / MariaDB', port: 3306, username: 'root' },
  redis: { name: 'Redis / Valkey', port: 6379, username: '' },
};

export interface Connection {
  engine: keyof typeof engines;
  host: string;
  port: number;
  username: string;
}

export interface DbProfile extends Connection {
  name: string;
  created_at: number;
}

export interface DbTestResult {
  reachable: boolean;
  latency_ms: number;
  error: string | null;
}

export function connectionOf({ engine, host, port, username }: Connection): Connection {
  return { engine, host: host.trim(), port, username: username.trim() };
}

export type SqlProfile = Omit<DbProfile, 'created_at'>;

export function profileTarget(p: SqlProfile) {
  return { profile: p.name, expected: connectionOf(p) };
}

export function profileDatabaseLink(profile: string, database: string, users = false) {
  return (
    '/databases?' + new URLSearchParams({ profile, tab: users ? 'users' : 'dbs', db: database })
  );
}

export function dbAddress({ host, port }: Connection) {
  return formatAddress(host, port);
}

export function probeConnection(
  connection: Connection,
  secret: { profile: string } | { password: string },
) {
  return api.post<DbTestResult>('/database-profiles/test', {
    ...connectionOf(connection),
    ...secret,
  });
}
