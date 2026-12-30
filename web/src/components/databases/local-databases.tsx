import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ArrowsClockwise as RefreshCw, Plus } from '@phosphor-icons/react';
import { InstanceTask } from '@/components/apps/instance-task';
import { useInstanceAction } from '@/components/apps/use-instance-action';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ArchiveLinks } from '@/components/apps/archive-links';
import { SqlTransfer } from './sql-transfer';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import { SqlDiagnostics } from './sql-diagnostics';
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogDescription,
} from '@/components/ui/dialog';
import { BackupWorkspace } from '@/components/backups/backup-workspace';
import { nativeSource, matchesInstanceLink } from '@/lib/databases/native';
import { DatabaseBackupActions } from './database-backup-actions';
import { LocalActionDialog } from './local-action-dialog';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { taskOutput } from '@/lib/tasks/output';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { RecipeControl } from '@/components/apps/recipe-control';
import { canManageRecipe, isLocalSql } from '@/lib/apps/instances';
import { pickLocalized } from '@/lib/apps/fields';
import type { AppArchive, InstalledAppInstance, LocalizedText } from '@/lib/apps/types';
import type { MessageKey } from '@/lib/i18n';

type Column = { key: string; label: LocalizedText };
const columnLabels: Partial<Record<string, MessageKey>> = {
  database: 'sql.database',
  user: 'runtime.username',
  encoding: 'sql.encoding',
  owner: 'sql.owner',
  collation: 'sql.collation',
  size: 'backups.size',
  access: 'sql.access',
  expiry: 'sql.expiry',
  host: 'runtime.address',
};
export type Inventory = {
  sql_import: boolean;
  sql_copy: boolean;
  diagnostics: 'postgres' | 'mysql' | null;
  columns: Column[];
  account_columns: Column[];
  databases: string[][];
  backup_names?: string[];
  accounts: string[][];
  linked_accounts: string[];
  linked_databases: string[];
  warning?: string;
};
type Action =
  | 'create'
  | 'drop'
  | 'drop-user'
  | 'user'
  | 'grant'
  | 'revoke'
  | 'password'
  | 'dump'
  | 'restore'
  | 'tables';
export type Selection = { action: Action; name: string; archive?: AppArchive };
const safeDb = (s: string) => /^[a-z][a-z0-9_]{0,47}$/.test(s);
const safeUser = (s: string) => /^[a-z][a-z0-9_]{0,30}$/.test(s);

export function LocalDatabases() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [instances, setInstances] = useState<InstalledAppInstance[]>();
  const [initial, setInitial] = useState<string>();
  const [revision, refresh] = useState(0);
  const [failure, setFailure] = useState('');
  const requested = params.get('instance') ?? initial;
  const instance = instances?.find(
    (i) => String(i.install_id) === requested && matchesInstanceLink(i, params),
  );
  useEffect(() => {
    let active = true;
    api
      .get<InstalledAppInstance[]>('/apps/installed', true)
      .then((data) => {
        if (active) {
          const local = data.filter(isLocalSql);
          setInstances(local);
          if (local.length) setInitial((current) => current ?? String(local[0].install_id));
          setFailure('');
        }
      })
      .catch((err: unknown) => {
        if (active) setFailure(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [revision]);
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <CardTitle>{t('sql.local')}</CardTitle>
        <div className="flex items-center gap-2">
          {!!instances?.length && (
            <NativeSelect
              aria-label={t('sql.source')}
              value={instance?.install_id ?? ''}
              onChange={(e) => {
                const next = new URLSearchParams(params);
                next.set('instance', e.target.value);
                next.delete('profile');
                next.delete('profile_at');
                next.delete('tab');
                next.delete('db');
                next.delete('installed_at');
                next.delete('package');
                next.delete('database');
                next.delete('archive');
                setParams(next, { replace: true });
                refresh((n) => n + 1);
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
          <Button
            variant="outline"
            size="icon"
            aria-label={t('common.refresh')}
            onClick={() => refresh((n) => n + 1)}
          >
            <RefreshCw weight="regular" />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : instance ? (
          <InventoryTable
            key={instance.install_id}
            instance={instance}
            refresh={revision}
            onUpdated={() => refresh((n) => n + 1)}
          />
        ) : (
          <p className="py-3 text-sm text-muted-foreground">
            {!instances
              ? t('common.loading')
              : requested !== undefined
                ? t('bk.sqlUnavailable')
                : t('sql.noInstance')}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function InventoryTable({
  instance,
  refresh,
  onUpdated,
}: {
  instance: InstalledAppInstance;
  refresh: number;
  onUpdated: () => void;
}) {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const archiveRevision = params.get('archive');
  const focus =
    !archiveRevision && params.get('instance') === String(instance.install_id)
      ? params.get('database')
      : null;
  const [selectedTab, selectTab] = useState('objects');
  const tab = archiveRevision ? 'archives' : focus ? 'objects' : selectedTab;
  function setTab(value: string) {
    selectTab(value);
    if (archiveRevision || focus) {
      const next = new URLSearchParams(params);
      next.delete('database');
      next.delete('archive');
      setParams(next, { replace: true });
    }
  }
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<{
    focus: string | null;
    snapshot?: Inventory;
    failure: string;
  }>();
  const snapshot = loaded?.focus === focus ? loaded.snapshot : undefined;
  const failure = loaded?.focus === focus ? loaded.failure : '';
  const [operation, setOperation] = useState<Selection>();
  const transfers = useTaskJobs();
  const [transfer, setTransfer] = useState<{
    kind: 'import' | 'copy';
    database: string;
    engine: 'postgres' | 'mysql';
  }>();
  const [transferring, setTransferring] = useState(false);
  const running = transfers.active.length > 0;
  const { run, busy, task, dismissTask } = useInstanceAction(
    instance,
    onUpdated,
    (action) => {
      if (['dump', 'restore', 'create', 'provision', 'user'].includes(action)) {
        setTab(action === 'dump' ? 'archives' : action === 'user' ? 'accounts' : 'objects');
        setQuery('');
      }
    },
    () => setOperation(undefined),
  );
  useEffect(() => {
    let active = true;
    api
      .get<Inventory>('/databases/' + instance.install_id + '/inventory', true)
      .then((data) => {
        if (active) {
          setLoaded({ focus, snapshot: data, failure: '' });
          const current = new Set(data.backup_names);
          setSelected((names) =>
            names.filter((name) => current.has(name) && (!focus || name === focus)),
          );
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setLoaded({ focus, failure: errorMessage(err) });
        }
      });
    return () => {
      active = false;
    };
  }, [refresh, instance.install_id, transfers.version, focus]);
  const linuxOnly = failure.toLowerCase().includes('linux host access');
  const accounts = tab === 'accounts';
  const backups = tab === 'archives';
  const diagnostics = tab === 'diagnostics';
  const matches = (values: string[]) =>
    focus
      ? values[0] === focus
      : values.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const rows = (accounts ? snapshot?.accounts : snapshot?.databases)?.filter(matches) ?? [];
  const choices = new Set(snapshot?.backup_names);
  const picked = selected.filter((name) => choices.has(name) && (!focus || name === focus));
  const pickedNames = new Set(picked);
  const batch = tab === 'objects' && choices.size > 0;
  const columns =
    (accounts ? snapshot?.account_columns : snapshot?.columns)?.map(({ key, label }) => {
      const standard = Object.hasOwn(columnLabels, key) ? columnLabels[key] : undefined;
      return label[locale] || (standard ? t(standard) : pickLocalized(label, locale, key));
    }) ?? [];
  function actionLabel(action: Action) {
    return action === 'drop-user' ? t('acct.drop') : t(`sql.${action}`);
  }
  function button(action: Action, name = '', archive?: AppArchive) {
    if (!instance.actions.some((a) => a.id === action)) return null;
    const linked =
      action === 'drop' &&
      snapshot?.linked_databases.some((db) => db.toLowerCase() === name.toLowerCase());
    if (linked)
      return (
        <span
          key={action}
          title={t('dbRemoval.linked')}
          className="self-center text-xs text-muted-foreground"
        >
          {t('acct.protected')}
        </span>
      );
    return (
      <Button
        key={action}
        size="sm"
        disabled={busy || running || !snapshot || !!failure}
        variant={name ? 'outline' : 'default'}
        className={
          action === 'drop' || action === 'drop-user' || action === 'revoke'
            ? 'text-destructive'
            : ''
        }
        onClick={() => {
          setOperation({ action, name, archive });
        }}
      >
        {!name && <Plus weight="bold" />}
        {actionLabel(action)}
      </Button>
    );
  }
  return (
    <div className="space-y-3">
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
            {(snapshot?.diagnostics || canManageRecipe(instance)) && (
              <TabsTrigger value="diagnostics">{t('diag.title')}</TabsTrigger>
            )}
          </TabsList>
        </Tabs>
        {archiveRevision || focus ? (
          <Button
            className="ml-auto"
            variant="outline"
            size="sm"
            onClick={() => {
              setTab(archiveRevision ? 'archives' : 'objects');
              setQuery('');
            }}
          >
            {t('common.viewAll')}
          </Button>
        ) : (
          !diagnostics && (
            <Input
              type="search"
              className="ml-auto max-w-52"
              placeholder={backups ? t('backups.fileName') : columns[0]}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )
        )}
        {!diagnostics && !backups && button(accounts ? 'user' : 'create')}
      </div>
      {batch && snapshot?.diagnostics && (
        <DatabaseBackupActions
          instance={instance}
          engine={snapshot.diagnostics}
          picked={picked}
          setSelected={setSelected}
          busy={busy || running}
          onJob={transfers.submitted}
          filter={focus || query}
          visible={rows.map((row) => row[0]).filter((name) => choices.has(name))}
        />
      )}
      {failure && (
        <Alert variant={linuxOnly || backups ? 'warning' : 'destructive'} className="text-xs">
          <AlertDescription className="break-all">
            {linuxOnly ? t('sql.linuxOnly') : failure}
          </AlertDescription>
        </Alert>
      )}
      {!accounts &&
        !backups &&
        !diagnostics &&
        snapshot?.diagnostics &&
        (!snapshot.sql_import || !snapshot.sql_copy) &&
        canManageRecipe(instance) && (
          <div className="rounded-md border bg-muted/20 p-3">
            <p className="text-sm text-muted-foreground">
              {t(snapshot.sql_import ? 'dbCopy.recipe' : 'sqlImport.recipe')}
            </p>
            <RecipeControl
              instance={instance}
              busy={busy || running}
              onUpdated={async () => onUpdated()}
            />
          </div>
        )}
      {accounts && snapshot?.warning && (
        <p role="alert" className="text-xs text-destructive">
          {snapshot.warning}
        </p>
      )}
      {task && (
        <div className="rounded-md border bg-muted/40 p-3 text-xs">
          <div className="flex items-center justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <InstanceTask task={task} />
            </div>
            {!busy && (
              <Button variant="ghost" size="xs" onClick={dismissTask}>
                {t('common.close')}
              </Button>
            )}
          </div>
          {!busy && task.status !== 'success' && task.output.includes('[sql created]') && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {t('acct.nativePartial')}
            </p>
          )}
          {task.output && (
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap font-mono">
              {taskOutput(task.output, t)}
            </pre>
          )}
        </div>
      )}
      {diagnostics && snapshot && !snapshot.diagnostics && canManageRecipe(instance) ? (
        <div className="rounded-md border bg-muted/20 p-4">
          <p className="text-sm text-muted-foreground">{t('diag.recipe')}</p>
          <RecipeControl instance={instance} busy={busy} onUpdated={async () => onUpdated()} />
        </div>
      ) : diagnostics && snapshot?.diagnostics ? (
        <SqlDiagnostics instance={instance.install_id} engine={snapshot.diagnostics} />
      ) : backups ? (
        <ArchiveTable
          key={refresh + '-' + transfers.version}
          installId={instance.install_id}
          query={query}
          revision={archiveRevision}
          restore={(archive) => button('restore', archive.name, archive)}
        />
      ) : !snapshot ? (
        !failure && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {batch && <TableHead className="w-9" aria-label={t('jobs.dbSet')} />}
              {columns.map((c) => (
                <TableHead key={c}>{c}</TableHead>
              ))}
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={columns.length + (batch ? 2 : 1)}
                  className="py-8 text-center text-muted-foreground"
                >
                  {focus ? t('bk.nativeGone', { name: focus }) : t('common.empty')}
                </TableCell>
              </TableRow>
            )}
            {rows.map((row) => (
              <TableRow key={row[0]}>
                {batch && (
                  <TableCell>
                    {choices.has(row[0]) && (
                      <input
                        type="checkbox"
                        className="accent-primary"
                        aria-label={row[0]}
                        checked={pickedNames.has(row[0])}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...picked, row[0]]
                              : picked.filter((name) => name !== row[0]),
                          )
                        }
                      />
                    )}
                  </TableCell>
                )}
                {row.map((v, i) => (
                  <TableCell key={i} className="max-w-72 truncate font-mono text-xs" title={v}>
                    {v}
                  </TableCell>
                ))}
                <TableCell>
                  <div className="flex flex-wrap justify-end gap-2">
                    {accounts && snapshot.linked_accounts.includes(row[0]) ? (
                      <span className="text-xs text-muted-foreground">{t('acct.protected')}</span>
                    ) : (accounts ? safeUser(row[0]) : safeDb(row[0])) ? (
                      accounts ? (
                        (['grant', 'revoke', 'password', 'drop-user'] as const).map((a) =>
                          button(a, row[0]),
                        )
                      ) : (
                        <>
                          {button('tables', row[0])}
                          {snapshot.diagnostics &&
                            (['import', 'copy'] as const).map(
                              (kind) =>
                                (kind === 'copy' ? snapshot.sql_copy : snapshot.sql_import) && (
                                  <Button
                                    key={kind}
                                    size="sm"
                                    variant="outline"
                                    disabled={busy || running}
                                    onClick={() => {
                                      if (snapshot.diagnostics)
                                        setTransfer({
                                          kind,
                                          engine: snapshot.diagnostics,
                                          database: row[0],
                                        });
                                    }}
                                  >
                                    {t(kind === 'copy' ? 'dbCopy.title' : 'sqlImport.title')}
                                  </Button>
                                ),
                            )}
                          {(!snapshot.sql_import || choices.has(row[0])) && button('dump', row[0])}
                          {button('drop', row[0])}
                        </>
                      )
                    ) : (
                      <span className="text-xs text-muted-foreground">{t('sql.unmanaged')}</span>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {transfer && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !transferring) setTransfer(undefined);
          }}
        >
          <DialogContent className="max-w-3xl" showCloseButton={!transferring}>
            <DialogHeader>
              <DialogTitle className="break-all">
                {t(transfer.kind === 'copy' ? 'dbCopy.title' : 'sqlImport.title')} ·{' '}
                {transfer.database}
              </DialogTitle>
              <DialogDescription>{instance.name}</DialogDescription>
            </DialogHeader>
            <SqlTransfer
              instance={instance.install_id}
              {...transfer}
              busy={transferring}
              setBusy={setTransferring}
              onSubmitted={(job) => {
                setTransfer(undefined);
                transfers.submitted(job);
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {transfers.dialog}
      {operation?.action === 'dump' && snapshot?.diagnostics && snapshot.sql_import ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setOperation(undefined);
          }}
        >
          <DialogContent className="max-w-5xl">
            <DialogHeader>
              <DialogTitle className="break-all">
                {actionLabel('dump')} · {operation.name}
              </DialogTitle>
              <DialogDescription>{instance.name}</DialogDescription>
            </DialogHeader>
            <div className="min-w-0 space-y-4">
              <BackupWorkspace
                onLeave={() => {
                  setOperation(undefined);
                  onUpdated();
                }}
                fixedNative={{
                  source: nativeSource(instance, snapshot.diagnostics),
                  all: false,
                  names: [operation.name],
                }}
              />
            </div>
          </DialogContent>
        </Dialog>
      ) : operation?.action === 'tables' && snapshot?.diagnostics ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setOperation(undefined);
          }}
        >
          <DialogContent className="max-w-5xl">
            <DialogHeader>
              <DialogTitle className="break-all">
                {t('sql.tables')} · {operation.name}
              </DialogTitle>
              <DialogDescription>{instance.name}</DialogDescription>
            </DialogHeader>
            <SqlDiagnostics
              instance={instance.install_id}
              engine={snapshot.diagnostics}
              database={operation.name}
            />
          </DialogContent>
        </Dialog>
      ) : (
        snapshot &&
        operation &&
        !failure && (
          <LocalActionDialog
            instance={instance}
            snapshot={snapshot}
            operation={operation}
            title={actionLabel(operation.action)}
            busy={busy}
            run={run}
            onClose={() => setOperation(undefined)}
          />
        )
      )}
    </div>
  );
}

function ArchiveTable({
  installId,
  query,
  revision,
  restore,
}: {
  installId: number;
  query: string;
  revision: string | null;
  restore: (file: AppArchive) => React.ReactNode;
}) {
  const { t } = useI18n();
  const [files, setFiles] = useState<AppArchive[]>();
  const load = useCallback(
    async (read: PollFetcher) => {
      setFiles(await read<AppArchive[]>('/apps/installed/' + installId + '/archives'));
    },
    [installId],
  );
  const { loadError } = usePolling(load, { delayMs: 0, pollMs: 0 });
  if (loadError)
    return (
      <p className="text-sm text-destructive" role="alert">
        {loadError}
      </p>
    );
  if (!files) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  const rows = files.filter((file) =>
    revision
      ? file.revision === revision
      : file.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (revision && !rows.length)
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('sqlImport.missing')}
      </p>
    );
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>
            {t('backups.fileName')} · {rows.length}
          </TableHead>
          <TableHead>{t('backups.size')}</TableHead>
          <TableHead>{t('backups.time')}</TableHead>
          <TableHead className="text-right">{t('common.actions')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0 && (
          <TableRow>
            <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
              {t('common.empty')}
            </TableCell>
          </TableRow>
        )}
        {rows.map((file) => (
          <TableRow key={file.revision}>
            <TableCell className="max-w-80 whitespace-normal break-all font-mono text-xs">
              {file.name}
            </TableCell>
            <TableCell>{formatBytes(file.size)}</TableCell>
            <TableCell>{formatTimestamp(file.modified)}</TableCell>
            <TableCell>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <ArchiveLinks installId={installId} archive={file} />
                {restore(file)}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
