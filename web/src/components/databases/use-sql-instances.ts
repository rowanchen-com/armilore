import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { isLocalSql } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';

export type SqlInstance = InstalledAppInstance & { sql_backup_engine: 'mysql' | 'postgres' };

export function isSqlBackupInstance(app: InstalledAppInstance): app is SqlInstance {
  return isLocalSql(app) && !!app.sql_backup_engine && app.runner_available;
}

// Share the same SQL capability filter for schedules, manual backups and restores.
export function useSqlInstances() {
  const [instances, setInstances] = useState<SqlInstance[]>();
  const load = useCallback(async (read: PollFetcher) => {
    const apps = await read<InstalledAppInstance[]>('/apps/installed');
    setInstances(apps.filter(isSqlBackupInstance));
  }, []);
  const { loading, loadError, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });
  return { instances, loading, error: loadError, refresh };
}
