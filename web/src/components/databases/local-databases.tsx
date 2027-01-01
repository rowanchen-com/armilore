import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { getCachedResponse } from '@/lib/query-cache';
import { toast } from 'sonner';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  Copy,
  DotsThree,
  Plus,
  ShieldSlash,
  Trash as Trash2,
  UploadSimple,
} from '@phosphor-icons/react';
import { EngineControls } from './engine-controls';
import { LocalKeys } from './keys/local-keys';
import { InstanceTask } from '@/components/apps/instance-task';
import { useInstanceAction } from '@/components/apps/use-instance-action';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CopyButton } from '@/components/common/copy-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { useTablePage } from '@/hooks/use-table-page';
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
  DialogPresence,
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
  mysql_accounts: boolean;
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
export type Selection = { action: Action; name: string; host?: string; archive?: AppArchive };
const safeDb = (s: string) => /^[a-z][a-z0-9_]{0,47}$/.test(s);
const safeUser = (s: string) => /^[a-z][a-z0-9_]{0,30}$/.test(s);

function localEngines(installed: InstalledAppInstance[]) {
  return installed.filter(
    (i) =>
      isLocalSql(i) || (i.deployment === 'standalone' && i.capabilities.includes('database.resp')),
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
                  next.delete('archive');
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
          <LocalKeys key={instance.install_id} instance={instance} revision={revision} />
        ) : instance ? (
          <InventoryTable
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
  const [query, setQuery] = usePanelCacheState('search', focus || archiveRevision ? undefined : 'databases.' + instance.install_id + '.' + tab, '');
  const [selected, setSelected] = useState<string[]>([]);
  const inventoryPath = '/databases/' + instance.install_id + '/inventory';
  const inventoryKey = inventoryPath + ':' + instance.package + ':' + instance.installed_at;
  const [loaded, setLoaded] = useState<Inventory | undefined>(() =>
    getCachedResponse<Inventory>(inventoryKey),
  );
  const [operation, setOperation] = useState<Selection>();
  const transfers = useTaskJobs();
  const [transfer, setTransfer] = useState<{
    kind: 'import' | 'copy';
    database: string;
    engine: 'postgres' | 'mysql';
  }>();
  const [transferring, setTransferring] = useState(false);
  const running = transfers.active.length > 0;
  const { run, busy, submitting, task, dismissTask } = useInstanceAction(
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
  const loadInventory = useCallback(
    async (read: PollFetcher) => {
      const data = await read<Inventory>(inventoryPath, inventoryKey);
      setLoaded(data);
      const current = new Set(data.backup_names);
      setSelected((names) => names.filter((name) => current.has(name)));
    },
    [inventoryPath, inventoryKey, setSelected],
  );
  const { loadError: failure } = usePolling(loadInventory, {
    pollMs: 0,
    delayMs: 0,
    refreshKey: refresh + transfers.version,
  });
  const snapshot = failure ? undefined : loaded;
  const linuxOnly = failure.toLowerCase().includes('linux host access');
  const accounts = tab === 'accounts';
  const backups = tab === 'archives';
  const diagnostics = tab === 'diagnostics';
  const matches = (values: string[]) =>
    focus
      ? values[0] === focus
      : values.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const rows = (accounts ? snapshot?.accounts : snapshot?.databases)?.filter(matches) ?? [];
  const hostIndex = snapshot?.account_columns.findIndex((c) => c.key === 'host') ?? -1;
  const accountHost = (row: string[]) =>
    accounts && snapshot?.mysql_accounts ? row[hostIndex] : undefined;
  const page = useTablePage(rows, JSON.stringify([tab, focus, query]), `databases.${tab}`);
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
  function button(action: Action, name = '', archive?: AppArchive, host?: string) {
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
        size={name ? 'sm' : 'default'}
        disabled={!snapshot || !!failure}
        variant={name ? 'outline' : 'default'}
        className={
          action === 'drop' || action === 'drop-user' || action === 'revoke'
            ? 'text-destructive'
            : ''
        }
        onClick={() => {
          setOperation({ action, name, archive, host });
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
            onClick={() => {
              setTab(archiveRevision ? 'archives' : 'objects');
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
          paged={!!page.pagination}
          visible={page.rows.map((row) => row[0]).filter((name) => choices.has(name))}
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
        <div className="overflow-hidden rounded-[10px] border border-border bg-card text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-muted/35 px-3.5 py-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {(task.status === 'running' || task.retrying) && (
                <Spinner className="size-3.5 text-primary" />
              )}
              <InstanceTask task={task} />
              {(task.status === 'running' || task.retrying) && (
                <div className="flex min-w-28 max-w-44 flex-1 items-center gap-2">
                  <ProgressBar
                    value={task.progress}
                    max={100}
                    className="flex-1"
                    aria-label={`${t('tasks.log')} #${task.id}`}
                  />
                  {task.progress != null && (
                    <span className="font-medium tabular-nums">{task.progress}%</span>
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1">
              {task.output && (
                <CopyButton
                  text={taskOutput(task.output, t)}
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground"
                />
              )}
              {!busy && (
                <Button variant="ghost" size="xs" onClick={dismissTask}>
                  {t('common.close')}
                </Button>
              )}
            </div>
          </div>
          {!busy && task.status !== 'success' && task.output.includes('[sql created]') && (
            <p
              role="alert"
              className="border-b border-destructive/20 bg-destructive/5 px-3.5 py-2 text-xs text-destructive"
            >
              {t('acct.nativePartial')}
            </p>
          )}
          {task.output && (
            <pre className="max-h-60 overflow-auto bg-muted/15 px-3.5 py-3 font-mono leading-relaxed whitespace-pre-wrap text-foreground">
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
        <>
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
                    {focus ? (
                      t('bk.nativeGone', { name: focus })
                    ) : query.trim() ? (
                      <>
                        {t('common.noResults')}{' '}
                        <Button variant="link" size="sm" onClick={() => setQuery('')}>
                          {t('common.clearFilters')}
                        </Button>
                      </>
                    ) : (
                      t('common.empty')
                    )}
                  </TableCell>
                </TableRow>
              )}
              {page.rows.map((row) => (
                <TableRow key={JSON.stringify([row[0], accountHost(row)])}>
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
                    <div className="flex items-center justify-end gap-1.5">
                      {accounts && snapshot.linked_accounts.includes(row[0]) ? (
                        <span className="text-xs text-muted-foreground">{t('acct.protected')}</span>
                      ) : (accounts ? safeUser(row[0]) : safeDb(row[0])) ? (
                        accounts ? (
                          (() => {
                            const hasRevoke = instance.actions.some((a) => a.id === 'revoke');
                            const hasDropUser = instance.actions.some((a) => a.id === 'drop-user');
                            const actionDisabled = !snapshot || !!failure;
                            return (
                              <>
                                {button('grant', row[0], undefined, accountHost(row))}
                                {button('password', row[0], undefined, accountHost(row))}
                                {(hasRevoke || hasDropUser) && (
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t('common.actions')}
                                        title={t('common.actions')}
                                      >
                                        <DotsThree weight="bold" className="size-4" />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="min-w-36">
                                      {hasRevoke && (
                                        <DropdownMenuItem
                                          disabled={actionDisabled}
                                          onSelect={() =>
                                            setOperation({
                                              action: 'revoke',
                                              name: row[0],
                                              host: accountHost(row),
                                            })
                                          }
                                        >
                                          <ShieldSlash className="size-4" />
                                          {actionLabel('revoke')}
                                        </DropdownMenuItem>
                                      )}
                                      {hasRevoke && hasDropUser && <DropdownMenuSeparator />}
                                      {hasDropUser && (
                                        <DropdownMenuItem
                                          variant="destructive"
                                          disabled={actionDisabled}
                                          onSelect={() =>
                                            setOperation({
                                              action: 'drop-user',
                                              name: row[0],
                                              host: accountHost(row),
                                            })
                                          }
                                        >
                                          <Trash2 className="size-4" />
                                          {actionLabel('drop-user')}
                                        </DropdownMenuItem>
                                      )}
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                )}
                              </>
                            );
                          })()
                        ) : (
                          (() => {
                            const canImport = Boolean(snapshot.diagnostics && snapshot.sql_import);
                            const canCopy = Boolean(snapshot.diagnostics && snapshot.sql_copy);
                            const hasDrop = instance.actions.some((a) => a.id === 'drop');
                            const linked = Boolean(
                              snapshot.linked_databases.some(
                                (db) => db.toLowerCase() === row[0].toLowerCase(),
                              ),
                            );
                            const actionDisabled = !snapshot || !!failure;
                            const hasOverflow = canImport || canCopy || hasDrop;
                            return (
                              <>
                                {button('tables', row[0])}
                                {(!snapshot.sql_import || choices.has(row[0])) &&
                                  button('dump', row[0])}
                                {linked && (
                                  <span
                                    title={t('dbRemoval.linked')}
                                    className="px-1 text-xs text-muted-foreground"
                                  >
                                    {t('acct.protected')}
                                  </span>
                                )}
                                {hasOverflow && (
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t('common.actions')}
                                        title={t('common.actions')}
                                      >
                                        <DotsThree weight="bold" className="size-4" />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="min-w-40">
                                      {canImport && (
                                        <DropdownMenuItem
                                          disabled={transferring}
                                          onSelect={() => {
                                            if (snapshot.diagnostics)
                                              setTransfer({
                                                kind: 'import',
                                                engine: snapshot.diagnostics,
                                                database: row[0],
                                              });
                                          }}
                                        >
                                          <UploadSimple className="size-4" />
                                          {t('sqlImport.title')}
                                        </DropdownMenuItem>
                                      )}
                                      {canCopy && (
                                        <DropdownMenuItem
                                          disabled={transferring}
                                          onSelect={() => {
                                            if (snapshot.diagnostics)
                                              setTransfer({
                                                kind: 'copy',
                                                engine: snapshot.diagnostics,
                                                database: row[0],
                                              });
                                          }}
                                        >
                                          <Copy className="size-4" />
                                          {t('dbCopy.title')}
                                        </DropdownMenuItem>
                                      )}
                                      {(canImport || canCopy) && hasDrop && !linked && (
                                        <DropdownMenuSeparator />
                                      )}
                                      {hasDrop && !linked && (
                                        <DropdownMenuItem
                                          variant="destructive"
                                          disabled={actionDisabled}
                                          onSelect={() =>
                                            setOperation({ action: 'drop', name: row[0] })
                                          }
                                        >
                                          <Trash2 className="size-4" />
                                          {actionLabel('drop')}
                                        </DropdownMenuItem>
                                      )}
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                )}
                              </>
                            );
                          })()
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
          {page.pagination && <TablePagination {...page.pagination} />}
        </>
      )}
      <DialogPresence>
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
      </DialogPresence>
      {transfers.dialog}
      <DialogPresence>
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
              busy={submitting}
              run={async (action, values, revision) => {
                if (busy) {
                  toast.info(t('apps.status.busy'));
                  return;
                }
                await run(action, values, revision);
              }}
              onChanged={(account) => {
                setOperation(undefined);
                setQuery('');
                setTab(account ? 'accounts' : 'objects');
                onUpdated();
              }}
              onClose={() => setOperation(undefined)}
            />
          )
        )}
      </DialogPresence>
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
