import { canonicalIp } from '@/lib/network';
import { api } from '@/lib/api';
import { formatAddress } from '@/lib/format';

export const engines = {
  postgres: { name: 'PostgreSQL', port: 5432, username: 'postgres' },
  mysql: { name: 'MySQL / MariaDB', port: 3306, username: 'root' },
  mongodb: { name: 'MongoDB', port: 27017, username: 'root' },
  redis: { name: 'Redis', port: 6379, username: '' },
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

const utf8 = new TextEncoder();
export function validProfileName(name: string) {
  const value = name.trim();
  return (
    value !== '' &&
    value !== '.' &&
    value !== '..' &&
    !/[\p{Cc}/\\]/u.test(value) &&
    utf8.encode(value).length <= 128
  );
}

export function validProfileUsername({ engine, username }: Connection) {
  return (
    (engine === 'redis' || !!username) &&
    !/\p{Cc}/u.test(username) &&
    utf8.encode(username).length <= 128
  );
}

export function validProfileHost(host: string) {
  if (host.includes(':') || /^(?:\d+\.){3}\d+$/.test(host)) return !!canonicalIp(host);
  return /^[a-zA-Z0-9_.-]{1,253}$/.test(host);
}
