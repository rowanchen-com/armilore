import { useCallback, useMemo, useState } from 'react';
import { apiRequest } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import type { Website } from '@/components/websites/types';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

export type BackupWebsite = Pick<
  Website,
  'id' | 'primary_domain' | 'document_root' | 'site_type' | 'spec'
>;

export function useBackupWebsites() {
  const [sites, setSites] = useState<BackupWebsite[]>();
  const load = useCallback(async (read: PollFetcher) => {
    const list = await read<BackupWebsite[]>('/websites');
    setSites(list.sort((a, b) => a.primary_domain.localeCompare(b.primary_domain)));
  }, []);
  const { loadError, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });
  return { sites, loadError, refresh };
}

export function canBackUpApp(app: InstalledAppInstance) {
  return app.install_id > 0 && !!app.install_dir;
}

export const scopeLabels = {
  panel: 'bk.scopePanel',
  website: 'bk.scopeWebsite',
  database: 'bk.scopeDatabase',
  instance_database: 'sql.local',
  app: 'bk.scopeApp',
  compose: 'bk.scopeCompose',
  directory: 'bk.scopeDirectory',
} as const;

export function directoryPath(value: string) {
  return value.replace(/\/+$/, '') || (value ? '/' : '');
}

export function validDirectory(path: string) {
  return (
    path.startsWith('/') &&
    path !== '/' &&
    path === path.trim() &&
    !path
      .split('/')
      .slice(1)
      .some((part) => !part || part === '.' || part === '..')
  );
}

// Track the input as well as the response. Revisiting a path must not reuse a
// previous request while the current plan is still being loaded.
export function useDirectoryPlan(value: string) {
  const path = directoryPath(value);
  const [generation, reload] = useState(0);
  const request = useMemo(() => ({ path, generation }), [path, generation]);
  const [plan, setPlan] = useState<{ request: typeof request; identity: string }>();
  const valid = validDirectory(path);
  const read = useCallback(
    async (_: PollFetcher, signal: AbortSignal) => {
      if (!valid) return;
      const { identity } = await apiRequest<{ identity: string }>(
        '/backup-records/directory-plan',
        {
          method: 'POST',
          body: JSON.stringify({ path: request.path }),
          signal,
          silent: true,
        },
      );
      if (!signal.aborted) setPlan({ request, identity });
    },
    [request, valid],
  );
  const { loading, loadError } = usePolling(read, { pollMs: 0, delayMs: 300 });
  const identity =
    valid && !loading && !loadError && plan?.request === request ? plan.identity : undefined;
  return { path, valid, identity, loadError, refresh: () => reload((v) => v + 1) };
}
