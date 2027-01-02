import { apiRequest } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { profileTarget, type DbProfile } from '@/lib/databases/profiles';

export type Server = DbProfile | InstalledAppInstance;
export type Engine = DbProfile['engine'];
export function databaseEngine(target: Server): Engine | undefined {
  if ('engine' in target) return target.engine;
  if (target.capabilities.includes('database.mongo')) return 'mongodb';
  if (target.capabilities.includes('database.redis')) return 'redis';
  if (target.capabilities.includes('database.sql'))
    return target.sql_backup_engine ?? target.sql_copy_engine;
}
export function serverRequest<T>(
  target: Server,
  operation: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const selection =
    'install_id' in target
      ? { instance: target.install_id, installed_at: target.installed_at }
      : { ...profileTarget(target), expected_created_at: target.created_at };
  return apiRequest<T>('/databases/ops/console', {
    method: 'POST',
    silent: true,
    signal,
    body: JSON.stringify({ target: selection, operation }),
  });
}
