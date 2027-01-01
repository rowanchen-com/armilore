import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import { BackupRecords } from '@/components/backups/backup-records';
import { RefreshButton } from '@/components/common/refresh-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { isLocalSql } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { matchesInstanceLink } from '@/lib/databases/instance';
import { getCachedResponse } from '@/lib/query-cache';
import { EngineControls } from './engine-controls';
import { LocalKeys } from './keys/local-keys';
import { LocalInventoryDialogs } from './local-inventory-dialogs';
import { LocalInventoryTable } from './local-inventory-table';
import { LocalInventoryToolbar } from './local-inventory-toolbar';
import { SqlDiagnostics } from './sql-diagnostics';
import { useLocalInventory } from './use-local-inventory';

function localEngines(installed: InstalledAppInstance[]) {
  return installed.filter(
    (item) => isLocalSql(item) || item.capabilities.includes('database.redis'),
  );
}

export function LocalDatabases() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [instances, setInstances] = useState<InstalledAppInstance[] | undefined>(() => {
    const cached = getCachedResponse<InstalledAppInstance[]>('/apps/installed');
    return cached && localEngines(cached);
  });
  const [first, setFirst] = useState<
    Pick<InstalledAppInstance, 'install_id' | 'installed_at' | 'package'> | undefined
  >(() => instances?.[0]);
  const [revision, bumpRevision] = useState(0);
  const requested = params.get('instance');
  const instance = instances?.find((i) =>
    requested === null
      ? first?.install_id === i.install_id &&
        first.installed_at === i.installed_at &&
        first.package === i.package
      : String(i.install_id) === requested && matchesInstanceLink(i, params),
  );
  const loadInstances = useCallback(async (read: PollFetcher) => {
    const installed = await read<InstalledAppInstance[]>('/apps/installed');
    const local = localEngines(installed);
    setInstances(local);
    setFirst((prev) => {
      const retained =
        prev &&
        local.some(
          (item) =>
            item.install_id === prev.install_id &&
            item.installed_at === prev.installed_at &&
            item.package === prev.package,
        );
      if (retained) return prev;
      const next = local[0];
      return next
        ? { install_id: next.install_id, installed_at: next.installed_at, package: next.package }
        : undefined;
    });
  }, []);
  const {
    refresh,
    loading,
    loadError: failure,
  } = usePolling(loadInstances, {
    trackProgress: false,
    pollMs: 0,
    delayMs: 0,
  });
  function reload() {
    refresh();
    bumpRevision((n) => n + 1);
  }
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <div className="flex w-full min-w-0 items-center justify-between gap-2">
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
            {t('sql.source')}
            {!!instances?.length && (
              <NativeSelect
                wrapperClassName="w-full max-w-full sm:w-64"
                aria-label={t('sql.source')}
                value={instance?.install_id ?? ''}
                onChange={(e) => {
                  const next = new URLSearchParams(params);
                  const app = instances.find((item) => String(item.install_id) === e.target.value);
                  if (!app) return;
                  next.set('instance', String(app.install_id));
                  next.set('installed_at', String(app.installed_at));
                  next.set('package', app.package);
                  next.delete('profile');
                  next.delete('profile_at');
                  next.delete('tab');
                  next.delete('db');
                  next.delete('database');
                  setParams(next, { replace: true });
                }}
              >
                {!instance && (
                  <NativeSelectOption value="" disabled>
                    {t('sql.source')}
                  </NativeSelectOption>
                )}
                {instances?.map((i) => (
                  <NativeSelectOption key={i.install_id} value={i.install_id}>
                    {i.app_name} · {i.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </label>
          <div className="flex items-center gap-2">
            {instance && isLocalSql(instance) && (
              <Button size="sm" variant="outline" disabled={loading} onClick={reload}>
                {t('sql.syncHost')}
              </Button>
            )}
            <RefreshButton loading={loading} onClick={reload} compact />
          </div>
        </div>
        {instance && (
          <EngineControls key={instance.install_id} instance={instance} reload={reload} />
        )}
      </CardHeader>
      <CardContent>
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : instance && !isLocalSql(instance) ? (
          <LocalKeys
            key={JSON.stringify([instance.install_id, instance.installed_at, instance.package])}
            instance={instance}
            revision={revision}
          />
        ) : instance ? (
          <InventoryPanel
            key={JSON.stringify([instance.install_id, instance.installed_at, instance.package])}
            instance={instance}
            refresh={revision}
            onUpdated={reload}
          />
        ) : (
          <p className="py-3 text-sm text-muted-foreground">
            {!instances
              ? t('common.loading')
              : requested !== null || first
                ? t('bk.sqlUnavailable')
                : t('sql.noInstance')}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function InventoryPanel({
  instance,
  refresh,
  onUpdated,
}: {
  instance: InstalledAppInstance;
  refresh: number;
  onUpdated: () => void;
}) {
  const inventory = useLocalInventory(instance, refresh);
  const { snapshot, diagnostics, backups, filename, transfers, working, setWorking } = inventory;
  return (
    <div className="space-y-3">
      <LocalInventoryToolbar inventory={inventory} />
      {diagnostics && snapshot?.diagnostics ? (
        <SqlDiagnostics instance={instance.install_id} engine={snapshot.diagnostics} />
      ) : backups ? (
        <BackupRecords
          key={filename}
          filter={new URLSearchParams({
            scope: 'instance_database',
            install_id: String(instance.install_id),
            ...(filename ? { filename } : {}),
          }).toString()}
          version={refresh + transfers.version}
          onSubmitted={transfers.submitted}
          onShowTask={transfers.show}
          working={working}
          setWorking={setWorking}
        />
      ) : (
        <LocalInventoryTable inventory={inventory} />
      )}
      <LocalInventoryDialogs inventory={inventory} onUpdated={onUpdated} />
    </div>
  );
}
