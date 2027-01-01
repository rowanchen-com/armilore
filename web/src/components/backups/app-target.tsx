import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { isSqlBackupInstance } from '@/components/databases/use-sql-instances';
import { instanceDatabaseLink, instanceSource } from '@/lib/databases/instance';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { canBackUpApp } from './backup-sources';

export function AppBackupHint({
  app,
  onLeave,
}: {
  app: InstalledAppInstance;
  onLeave?: () => void;
}) {
  const { t } = useI18n();
  const cold =
    app.capabilities.some((cap) => cap.startsWith('database.')) ||
    ['database', 'cache'].includes(app.group) ||
    !!app.catalog_missing;
  return (
    <>
      {t('bk.appFiles')}
      {cold && (
        <span className="mt-1 block font-medium text-foreground">
          {t('bk.coldApp')}
          {isSqlBackupInstance(app) && (
            <Link
              className="ms-1 underline underline-offset-2"
              to={instanceDatabaseLink(instanceSource(app, app.sql_backup_engine))}
              onClick={onLeave}
            >
              {t('bk.liveSql')}
            </Link>
          )}
        </span>
      )}
    </>
  );
}

export function AppTarget({
  id,
  name,
  onChange,
  project = false,
}: {
  project?: boolean;
  id?: number;
  name?: string;
  onChange: (app: InstalledAppInstance) => void;
}) {
  const { t } = useI18n();
  const [instances, setInstances] = useState<InstalledAppInstance[]>();
  const load = useCallback(async (read: PollFetcher) => {
    const all = await read<InstalledAppInstance[]>('/apps/installed');
    setInstances(all.filter(canBackUpApp).sort((a, b) => a.name.localeCompare(b.name)));
  }, []);
  const { loadError, refresh } = usePolling(load, { delayMs: 0, pollMs: 0 });
  const selected = instances?.find((entry) => entry.install_id === id && entry.name === name);
  return (
    <div className="min-w-0 max-w-full flex-1 basis-64 space-y-1.5">
      <NativeSelect
        wrapperClassName="w-full"
        aria-label={t('bk.scopeApp')}
        disabled={!instances?.length}
        value={selected?.install_id ?? ''}
        onChange={(e) => {
          const app = instances?.find((entry) => entry.install_id === Number(e.target.value));
          if (app) onChange(app);
        }}
      >
        <NativeSelectOption value="" disabled>
          {t(instances || loadError ? 'bk.chooseApp' : 'common.loading')}
        </NativeSelectOption>
        {instances?.map((app) => (
          <NativeSelectOption key={app.install_id} value={app.install_id}>
            {[app.name, app.app_name !== app.name && app.app_name, app.version]
              .filter(Boolean)
              .join(' · ')}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {selected && !project && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          <span className="block break-all font-mono">{selected.install_dir}</span>
          <AppBackupHint app={selected} />
        </p>
      )}
      {instances && name && !selected && (
        <p role="alert" className="break-all text-xs text-destructive">
          {name} · {t('bk.appMissing')}
        </p>
      )}
      {(loadError || (instances && !instances.length)) && (
        <div className="text-xs text-muted-foreground">
          {loadError || t('bk.noApps')}
          <Button type="button" size="xs" variant="link" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </div>
      )}
    </div>
  );
}
