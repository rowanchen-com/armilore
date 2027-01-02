import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  ArrowLeft,
  Copy,
  DotsThree,
  Plus,
  Trash as Trash2,
  UploadSimple,
  UserPlus,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { DatabaseBackupActions } from './database-backup-actions';
import { BackupWorkspace } from '@/components/backups/backup-workspace';
import { TaskLogView } from '@/components/tasks/task-log-dialog';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import { CopyButton } from '@/components/common/copy-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, errorMessage } from '@/lib/api';
import { dbAddress, engines, profileTarget, type DbProfile } from '@/lib/databases/profiles';
import { ProfileSwitch } from './keys/connections';
import { KeyBrowser } from './keys/key-browser';
import { Keyspaces, type Keyspace } from './keys/keyspaces';
import { RemoteAccounts } from './remote-accounts';
import { accountName, type SqlAccount } from '@/lib/databases/sql-account';
import { RemoteAccountEditor } from './remote-account-editor';
import { RemoteDatabaseForm } from './remote-database-form';
import { RemoteAccountForm } from './remote-account-form';
import { SqlTransfer } from './sql-transfer';
import { SqlDiagnostics } from './sql-diagnostics';
import { RemoveDatabase } from './remove-database';

interface Inventory {
  databases: string[];
  grantable: string[];
  selectable?: string[];
  backup_names?: string[];
  users: SqlAccount[] | null;
}

type Tab = 'dbs' | 'users' | 'slow' | 'keys' | 'diagnostics';
type Detail =
  | { kind: 'database' }
  | { kind: 'account' | 'backup' | 'remove' | 'tables' | 'import' | 'copy'; database: string }
  | { kind: 'manage'; user: SqlAccount };
type Report = Inventory | { keyspaces: Keyspace[] } | { output: string } | { error: string };

export function RemoteDbOpsDialog({
  profile,
  profiles,
  onSwitch,
  onClose,
}: {
  profile: DbProfile;
  profiles: DbProfile[];
  onSwitch: (profile: DbProfile) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const redis = profile.engine === 'redis';
  const requested = params.get('tab');
  const tab: Tab = redis
    ? requested === 'slow' || requested === 'dbs'
      ? requested
      : 'keys'
    : requested === 'users' || requested === 'diagnostics'
      ? requested
      : 'dbs';
  const focus = redis ? null : params.get('db');
  function setTab(value: Tab, clearFocus = false) {
    const next = new URLSearchParams(params);
    next.set('tab', value);
    if (clearFocus) next.delete('db');
    setParams(next, { replace: true });
  }
  const [detail, setDetail] = useState<Detail>();
  const [report, setReport] = useState<Report>();
  const [dbIndex, setDbIndex] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState<{ database: string; reason: string }>();
  const jobs = useTaskJobs();
  const [lastRemoval, setLastRemoval] = useState<{ database: string; id: number }>();
  const connections = redis ? profiles.filter((p) => p.engine === 'redis') : [];
  const mysql = profile.engine === 'mysql';
  const slow = redis && tab === 'slow';
  const diagnostics = tab === 'diagnostics';
  const keys = redis && tab === 'keys';
  const inventory = report && 'databases' in report ? report : undefined;

  const databases =
    inventory?.databases.filter((name) =>
      focus ? name === focus : name.toLowerCase().includes(filter.trim().toLowerCase()),
    ) ?? [];
  const choices = new Set(inventory?.backup_names);
  const picked = selected.filter((name) => choices.has(name));
  const pickedNames = new Set(picked);
  useEffect(() => {
    if (keys || diagnostics) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<Report>(slow ? '/databases/ops/slow-queries' : '/databases/ops/inventory', {
      method: 'POST',
      signal,
      body: JSON.stringify({
        ...profileTarget(profile),
        expected_created_at: profile.created_at,
        include_users: slow ? undefined : !redis,
      }),
    })
      .then((data) => {
        if (signal.aborted) return;
        if ('databases' in data) {
          const current = new Set(data.backup_names);
          setSelected((names) => names.filter((name) => current.has(name)));
        }
        setReport(data);
      })
      .catch((e: unknown) => {
        if (!signal.aborted) setReport({ error: errorMessage(e) });
      });
    return () => controller.abort();
  }, [profile, generation, slow, redis, keys, diagnostics, jobs.version]);

  function refresh() {
    setReport(undefined);
    setGeneration((n) => n + 1);
  }
  function accountChanged() {
    setNotice(undefined);
    setDetail(undefined);
    setTab('users');
    refresh();
  }
  const title =
    detail?.kind === 'manage'
      ? accountName(detail.user)
      : detail?.kind === 'database'
        ? t('dbops.createDb')
        : detail?.kind === 'account'
          ? t('sql.user')
          : detail?.kind === 'backup'
            ? t('sql.archives')
            : detail?.kind === 'remove'
              ? t('sql.drop')
              : detail?.kind === 'tables'
                ? t('sql.tables') + ' · ' + detail.database
                : detail?.kind === 'import' || detail?.kind === 'copy'
                  ? t(detail.kind === 'copy' ? 'dbCopy.title' : 'sqlImport.title') +
                    ' · ' +
                    detail.database
                  : profile.name;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        drawer
        scrollable={false}
        showCloseButton={!busy}
        className={
          jobs.open !== null
            ? 'max-w-4xl'
            : detail?.kind === 'backup'
              ? 'max-w-6xl'
              : keys || diagnostics || detail?.kind === 'tables' || detail?.kind === 'remove'
                ? 'max-w-5xl'
                : 'max-w-4xl'
        }
      >
        {jobs.open !== null ? (
          <TaskLogView
            taskId={jobs.open}
            title={profile.name}
            onBack={jobs.close}
            onClose={jobs.close}
            onNavigate={onClose}
            onCompleted={(_, output) => jobs.complete(jobs.open!, output)}
          />
        ) : (
          <>
            <DialogHeader>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 pr-3">
                <DialogTitle className="flex min-w-0 items-center gap-2">
                  {detail && (
                    <Button
                      variant="outline"
                      size="icon-sm"
                      aria-label={t(tab === 'users' ? 'dbops.users' : 'dbops.databases')}
                      disabled={busy}
                      onClick={() => {
                        setDetail(undefined);
                        if (detail.kind === 'backup') refresh();
                      }}
                    >
                      <ArrowLeft className="size-4" />
                    </Button>
                  )}
                  <span className="truncate" title={title}>
                    {title}
                  </span>
                </DialogTitle>
                {connections.length > 1 && connections.some((p) => p.name === profile.name) && (
                  <ProfileSwitch
                    current={profile.name}
                    profiles={connections}
                    open={onSwitch}
                    disabled={busy}
                  />
                )}
                {!detail && !keys && !diagnostics && (
                  <RefreshButton size="sm" loading={!report} disabled={busy} onClick={refresh} />
                )}
              </div>
              <DialogDescription className="break-all">
                {detail && profile.name + ' · '}
                {engines[profile.engine].name} · {dbAddress(profile)}
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              {detail?.kind === 'import' || detail?.kind === 'copy' ? (
                <SqlTransfer
                  kind={detail.kind}
                  profile={profile}
                  database={detail.database}
                  busy={busy}
                  setBusy={setBusy}
                  onSubmitted={(job) => {
                    setDetail(undefined);
                    jobs.submitted(job);
                  }}
                />
              ) : detail?.kind === 'tables' ? (
                <SqlDiagnostics profile={profile} database={detail.database} />
              ) : detail?.kind === 'remove' ? (
                <RemoveDatabase
                  key={detail.database}
                  profile={profile}
                  database={detail.database}
                  busy={busy}
                  setBusy={setBusy}
                  onCancel={() => setDetail(undefined)}
                  onSubmitted={(job) => {
                    setLastRemoval({ database: detail.database, id: job.task_id });
                    setSelected((current) => current.filter((name) => name !== detail.database));
                    setDetail(undefined);
                    jobs.submitted(job);
                  }}
                />
              ) : detail?.kind === 'backup' ? (
                <div className="min-w-0 space-y-4">
                  <BackupWorkspace fixedDatabase={{ profile, name: detail.database }} />
                </div>
              ) : detail?.kind === 'manage' && inventory ? (
                <RemoteAccountEditor
                  profile={profile}
                  user={detail.user}
                  databases={inventory.grantable}
                  busy={busy}
                  setBusy={setBusy}
                  onChanged={accountChanged}
                />
              ) : detail?.kind === 'database' && inventory ? (
                <RemoteDatabaseForm
                  profile={profile}
                  existing={inventory.databases}
                  users={inventory.users}
                  busy={busy}
                  setBusy={setBusy}
                  onCancel={() => setDetail(undefined)}
                  onCreated={(database, reason) => {
                    setFilter('');
                    if (focus) setTab('dbs', true);
                    setDetail(undefined);
                    setNotice(reason ? { database, reason } : undefined);
                    if (!reason) toast.success(t('dbops.created', { name: database }));
                    refresh();
                  }}
                />
              ) : detail?.kind === 'account' && inventory ? (
                <RemoteAccountForm
                  profile={profile}
                  choices={inventory.grantable}
                  initialDatabase={detail.database}
                  busy={busy}
                  setBusy={setBusy}
                  onCancel={() => setDetail(undefined)}
                  onCreated={accountChanged}
                />
              ) : (
                <div className="min-w-0 space-y-4">
                  <Tabs
                    value={tab}
                    onValueChange={(key) => {
                      if (busy) return;
                      if (
                        (key === 'slow') !== slow ||
                        keys ||
                        key === 'keys' ||
                        diagnostics ||
                        key === 'diagnostics'
                      )
                        setReport(undefined);
                      setTab(key as Tab);
                    }}
                  >
                    <TabsList>
                      {redis && <TabsTrigger value="keys">{t('kv.keys')}</TabsTrigger>}
                      <TabsTrigger value="dbs">
                        {t(redis ? 'dbops.redisInfo' : 'dbops.databases')}
                      </TabsTrigger>
                      {!redis && <TabsTrigger value="users">{t('dbops.users')}</TabsTrigger>}
                      {redis ? (
                        <TabsTrigger value="slow">{t('dbops.slowQueries')}</TabsTrigger>
                      ) : (
                        <TabsTrigger value="diagnostics">{t('diag.title')}</TabsTrigger>
                      )}
                    </TabsList>
                  </Tabs>
                  {focus && inventory && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                      <span className="mr-auto min-w-0 wrap-anywhere">
                        {t('dbops.dbName')} · <strong>{focus}</strong>
                      </span>
                      {!databases.length && (
                        <span role="alert" className="text-destructive">
                          {t('bk.bindingChanged')}
                        </span>
                      )}
                      <Button
                        variant="link"
                        size="sm"
                        disabled={busy}
                        onClick={() => setTab(tab, true)}
                      >
                        {t('common.viewAll')}
                      </Button>
                    </div>
                  )}
                  {diagnostics && <SqlDiagnostics profile={profile} setBusy={setBusy} />}
                  {notice && !diagnostics && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 p-3 text-sm"
                    >
                      <div className="min-w-48 flex-1 break-words">
                        <p className="font-medium">
                          {t('acct.partial', { database: notice.database })}
                        </p>
                        <p className="text-destructive">{notice.reason}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || !inventory}
                        onClick={() => {
                          setTab('users');
                          setNotice(undefined);
                        }}
                      >
                        {t('dbops.users')}
                      </Button>
                      {inventory?.grantable.includes(notice.database) && (
                        <Button
                          size="sm"
                          onClick={() => setDetail({ kind: 'account', database: notice.database })}
                        >
                          {t('sql.user')}
                        </Button>
                      )}
                    </div>
                  )}
                  {keys && (
                    <KeyBrowser
                      profile={profile}
                      working={busy}
                      setWorking={setBusy}
                      initialDb={dbIndex}
                      onDbChange={setDbIndex}
                    />
                  )}
                  {redis && tab === 'dbs' && report && 'keyspaces' in report && (
                    <Keyspaces
                      items={report.keyspaces}
                      open={(n) => {
                        setDbIndex(n);
                        setReport(undefined);
                        setTab('keys');
                      }}
                    />
                  )}
                  {!keys && !diagnostics && !report && (
                    <div
                      role="status"
                      className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
                    >
                      <Spinner className="size-4" />
                      {t('common.loading')}
                    </div>
                  )}
                  {report && 'error' in report && (
                    <p
                      role="alert"
                      className="rounded-md border border-destructive/30 p-3 text-sm text-destructive"
                    >
                      {report.error}
                    </p>
                  )}
                  {report && 'output' in report && (
                    <pre className="max-h-[52vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
                      {report.output.trim() || t('common.empty')}
                    </pre>
                  )}
                  {inventory && tab === 'dbs' && (
                    <>
                      {lastRemoval && (
                        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
                          <span className="mr-auto break-all">
                            {t('sql.drop')} · {lastRemoval.database}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => jobs.show(lastRemoval.id)}
                          >
                            {t('tasks.log')} #{lastRemoval.id}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={jobs.active.includes(lastRemoval.id)}
                            onClick={() =>
                              setDetail({ kind: 'backup', database: lastRemoval.database })
                            }
                          >
                            {t('sql.archives')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setLastRemoval(undefined)}
                          >
                            {t('common.close')}
                          </Button>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        {!focus && (
                          <SearchField
                            label={t('acct.searchDb')}
                            className="min-w-40 flex-1 sm:w-auto"
                            value={filter}
                            onChange={setFilter}
                          />
                        )}
                        <Button disabled={busy} onClick={() => setDetail({ kind: 'database' })}>
                          <Plus weight="bold" className="size-4" />
                          {t('dbops.createDb')}
                        </Button>
                      </div>
                      {choices.size > 0 && (
                        <DatabaseBackupActions
                          profile={profile}
                          picked={picked}
                          setSelected={setSelected}
                          busy={busy}
                          filter={focus || filter}
                          visible={databases.filter((name) => choices.has(name))}
                          onJob={jobs.submitted}
                        />
                      )}
                      <div className="max-h-[48vh] overflow-auto rounded-md border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>{t('dbops.dbName')}</TableHead>
                              <TableHead className="text-right">{t('common.actions')}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {!databases.length && (
                              <TableRow>
                                <TableCell
                                  colSpan={2}
                                  className="py-6 text-center text-muted-foreground"
                                >
                                  {t('common.empty')}
                                </TableCell>
                              </TableRow>
                            )}
                            {databases.map((name) => (
                              <TableRow key={name}>
                                <TableCell>
                                  <div className="flex items-center gap-1 font-mono">
                                    {choices.has(name) && (
                                      <NativeInput
                                        className="accent-primary"
                                        type="checkbox"
                                        aria-label={name}
                                        checked={pickedNames.has(name)}
                                        onChange={(e) =>
                                          setSelected(
                                            e.target.checked
                                              ? [...picked, name]
                                              : picked.filter((n) => n !== name),
                                          )
                                        }
                                      />
                                    )}
                                    {name}
                                    <CopyButton text={name} size="icon-xs" variant="ghost" />
                                  </div>
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    {choices.has(name) && (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() =>
                                          setDetail({ kind: 'tables', database: name })
                                        }
                                      >
                                        {t('sql.tables')}
                                      </Button>
                                    )}
                                    {inventory.selectable?.includes(name) && (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() =>
                                          setDetail({ kind: 'backup', database: name })
                                        }
                                      >
                                        {t('sql.dump')}
                                      </Button>
                                    )}
                                    {(inventory.grantable.includes(name) || choices.has(name)) && (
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
                                          {inventory.grantable.includes(name) && (
                                            <DropdownMenuItem
                                              disabled={busy}
                                              onSelect={() =>
                                                setDetail({ kind: 'account', database: name })
                                              }
                                            >
                                              <UserPlus className="size-4" />
                                              {t('sql.user')}
                                            </DropdownMenuItem>
                                          )}
                                          {choices.has(name) && (
                                            <>
                                              <DropdownMenuItem
                                                disabled={busy || jobs.active.length > 0}
                                                onSelect={() =>
                                                  setDetail({ kind: 'import', database: name })
                                                }
                                              >
                                                <UploadSimple className="size-4" />
                                                {t('sqlImport.title')}
                                              </DropdownMenuItem>
                                              <DropdownMenuItem
                                                disabled={busy || jobs.active.length > 0}
                                                onSelect={() =>
                                                  setDetail({ kind: 'copy', database: name })
                                                }
                                              >
                                                <Copy className="size-4" />
                                                {t('dbCopy.title')}
                                              </DropdownMenuItem>
                                              <DropdownMenuSeparator />
                                              <DropdownMenuItem
                                                variant="destructive"
                                                disabled={busy || jobs.active.length > 0}
                                                onSelect={() =>
                                                  setDetail({ kind: 'remove', database: name })
                                                }
                                              >
                                                <Trash2 className="size-4" />
                                                {t('sql.drop')}
                                              </DropdownMenuItem>
                                            </>
                                          )}
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </>
                  )}
                  {inventory && tab === 'users' && (
                    <RemoteAccounts
                      mysql={mysql}
                      users={inventory.users}
                      create={() =>
                        setDetail({
                          kind: 'account',
                          database: focus && inventory.grantable.includes(focus) ? focus : '',
                        })
                      }
                      manage={(user) => setDetail({ kind: 'manage', user })}
                    />
                  )}
                </div>
              )}
            </DialogBody>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
