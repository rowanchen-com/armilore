import { useCallback, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { apiRequest } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { KeyBrowser } from './key-browser';
import { Keyspaces, type Keyspace } from './keyspaces';

export function LocalKeys({
  instance,
  revision,
}: {
  instance: InstalledAppInstance;
  revision: number;
}) {
  const { t } = useI18n();
  const [tab, select] = useState('keys');
  const [working, setWorking] = useState(false);
  const [db, setDb] = useState(0);
  const [keyspaces, setKeyspaces] = useState<Keyspace[]>();
  const [slow, setSlow] = useState<string>();
  const { install_id, installed_at } = instance;
  const load = useCallback(
    async (read: PollFetcher, signal: AbortSignal) => {
      if (tab === 'dbs') {
        const inventory = await read<{ keyspaces: Keyspace[] }>(
          '/databases/' + install_id + '/inventory',
          null,
        );
        setKeyspaces(inventory.keyspaces);
      } else if (tab === 'slow') {
        const report = await apiRequest<{ output: string }>('/databases/ops/slow-queries', {
          method: 'POST',
          signal,
          body: JSON.stringify({ instance: install_id, installed_at }),
        });
        signal.throwIfAborted();
        setSlow(report.output);
      }
    },
    [tab, install_id, installed_at],
  );
  const { loadError, loading } = usePolling(load, { pollMs: 0, delayMs: 0, refreshKey: revision });

  return (
    <div className="space-y-3">
      <Tabs value={tab} onValueChange={(next) => !working && select(next)}>
        <TabsList>
          <TabsTrigger value="keys">{t('kv.keys')}</TabsTrigger>
          <TabsTrigger value="dbs">{t('dbops.redisInfo')}</TabsTrigger>
          <TabsTrigger value="slow">{t('dbops.slowQueries')}</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'keys' ? (
        <KeyBrowser
          key={revision}
          profile={instance}
          working={working}
          setWorking={setWorking}
          initialDb={db}
          onDbChange={setDb}
        />
      ) : loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      ) : loading ? (
        <p role="status">{t('common.loading')}</p>
      ) : tab === 'dbs' ? (
        <Keyspaces
          items={keyspaces ?? []}
          open={(n) => {
            setDb(n);
            select('keys');
          }}
        />
      ) : (
        <pre className="max-h-[52vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
          {slow?.trim() || t('common.empty')}
        </pre>
      )}
    </div>
  );
}
