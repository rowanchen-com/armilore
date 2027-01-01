import { Link } from 'react-router';
import { SearchField } from '@/components/common/search-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { DatabaseBackupActions } from './database-backup-actions';
import { LocalActionButton } from './local-inventory-actions';
import type { LocalInventory } from './use-local-inventory';

export function LocalInventoryToolbar({ inventory }: { inventory: LocalInventory }) {
  const { t } = useI18n();
  const {
    instance,
    tab,
    setTab,
    query,
    setQuery,
    focus,
    accounts,
    backups,
    diagnostics,
    snapshot,
    working,
    transfers,
    running,
    failure,
    lastBackup,
    setLastBackup,
    actions,
  } = inventory;
  const { columns, batch, picked, setSelected, page, choices } = inventory.table;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v);
            setQuery('');
          }}
          className="min-w-0 overflow-x-auto"
        >
          <TabsList>
            <TabsTrigger value="objects">
              {t('sql.objects')}
              {snapshot && ' · ' + snapshot.databases.length}
            </TabsTrigger>
            <TabsTrigger value="accounts">
              {t('sql.accounts')}
              {snapshot && !snapshot.warning && ' · ' + snapshot.accounts.length}
            </TabsTrigger>
            <TabsTrigger value="archives">{t('sql.archives')}</TabsTrigger>
            {snapshot?.diagnostics && (
              <TabsTrigger value="diagnostics">{t('diag.title')}</TabsTrigger>
            )}
          </TabsList>
        </Tabs>
        {focus ? (
          <Button
            className="ml-auto"
            variant="outline"
            onClick={() => {
              setTab('objects');
              setQuery('');
            }}
          >
            {t('common.viewAll')}
          </Button>
        ) : (
          !diagnostics && (
            <SearchField
              label={backups ? t('backups.fileName') : columns[0] || t('common.name')}
              className="sm:ml-auto sm:w-56"
              value={query}
              onChange={setQuery}
              disabled={backups && working}
            />
          )
        )}
        {!diagnostics && !backups && (
          <LocalActionButton actions={actions} action={accounts ? 'user' : 'create'} />
        )}
      </div>
      {batch && snapshot?.diagnostics && (
        <DatabaseBackupActions
          instance={instance}
          engine={snapshot.diagnostics}
          picked={picked}
          setSelected={setSelected}
          busy={running}
          onJob={transfers.submitted}
          filter={focus || query}
          paged={!!page.pagination}
          visible={page.rows.map((row) => row[0]).filter((name) => choices.has(name))}
        />
      )}
      {failure && !backups && (
        <Alert variant="destructive" className="text-xs">
          <AlertDescription className="break-all">{failure}</AlertDescription>
        </Alert>
      )}
      {lastBackup && tab === 'objects' && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
          <span>{t('dbRemoval.done')}</span>
          <Button size="sm" variant="link" asChild>
            <Link to={'/backups?record=' + lastBackup}>
              {t('bk.history')} #{lastBackup}
            </Link>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setLastBackup(undefined)}>
            {t('common.close')}
          </Button>
        </div>
      )}
      {accounts && snapshot?.warning && (
        <p role="alert" className="text-xs text-destructive">
          {snapshot.warning}
        </p>
      )}
    </>
  );
}
