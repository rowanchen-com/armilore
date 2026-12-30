import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { canManageRecipe, isLocalSql } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';

export type SqlInstance = InstalledAppInstance & { sql_backup_engine: 'mysql' | 'postgres' };

// Scheduled exports, manual backups and restores must agree on which recipes
// can produce and consume a native, checksummed archive.
export function useNativeBackupInstances() {
  const [instances, setInstances] = useState<SqlInstance[]>();
  const load = useCallback(async (read: PollFetcher) => {
    const apps = await read<InstalledAppInstance[]>('/apps/installed');
    setInstances(
      apps.filter(
        (app): app is SqlInstance =>
          isLocalSql(app) &&
          canManageRecipe(app) &&
          !!app.sql_backup_engine &&
          app.runner_available,
      ),
    );
  }, []);
  const { loading, loadError, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });
  return { instances, loading, error: loadError, refresh };
}
