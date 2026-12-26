import { useEffect, useState, useRef } from 'react';
import { useSearchParams, Link } from 'react-router';
import { ArrowsClockwise as RefreshCw, Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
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
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { waitForTaskWithOutput, type InstalledAppInstance } from '@/lib/app-catalog';

type Archive = { name: string; size: number; modified: number };
type Inventory = {
  databases: string[][];
  accounts: string[][];
  archives: Archive[];
  warning?: string;
};
type Action =
  | 'create'
  | 'drop'
  | 'user'
  | 'grant'
  | 'revoke'
  | 'password'
  | 'dump'
  | 'restore'
  | 'tables';
type Selection = { action: Action; name: string };
const safeDb = (s: string) => /^[a-z][a-z0-9_]{0,47}$/.test(s);
const safeUser = (s: string) => /^[a-z][a-z0-9_]{0,30}$/.test(s);

export function LocalDatabases() {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const [instances, setInstances] = useState<InstalledAppInstance[]>();
  const [chosen, setChosen] = useState<number>();
  const [revision, refresh] = useState(0);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const requested = chosen ?? Number(params.get('instance'));
  const instance = instances?.find((i) => i.install_id === requested) ?? instances?.[0];
  useEffect(() => {
    let active = true;
    api
      .get<InstalledAppInstance[]>('/apps/installed', true)
      .then((data) => {
        if (active) {
          setInstances(
            data.filter(
              (i) =>
                !i.adopted &&
                i.deployment !== 'container' &&
                (i.capabilities?.includes('database.sql') ??
                  ['mysql', 'mariadb', 'percona', 'postgresql'].includes(i.package)),
            ),
          );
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
          {instance && (
            <NativeSelect
              aria-label={t('sql.source')}
              disabled={busy}
              value={instance.install_id}
              onChange={(e) => setChosen(Number(e.target.value))}
            >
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
            disabled={busy}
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
            busy={busy}
            setBusy={setBusy}
          />
        ) : (
          <p className="py-3 text-sm text-muted-foreground">
            {instances ? t('sql.noInstance') : t('common.loading')}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function InventoryTable({
  instance,
  refresh,
  busy,
  setBusy,
}: {
  instance: InstalledAppInstance;
  refresh: number;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const { t } = useI18n();
  const pg = instance.package === 'postgresql';
  const [tab, setTab] = useState('objects');
  const [query, setQuery] = useState('');
  const [snapshot, setSnapshot] = useState<Inventory>();
  const [failure, setFailure] = useState('');
  const [version, reload] = useState(0);
  const [operation, setOperation] = useState<Selection>();
  const [target, setTarget] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [output, setOutput] = useState('');
  const [task, setTask] = useState<number>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    api
      .get<Inventory>('/databases/' + instance.install_id + '/inventory', true)
      .then((data) => {
        if (active) {
          setSnapshot(data);
          setFailure('');
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setFailure(errorMessage(err));
          setSnapshot(undefined);
        }
      });
    return () => {
      active = false;
    };
  }, [refresh, version, instance.install_id]);
  if (failure) {
    const linuxOnly = failure.toLowerCase().includes('linux host access');
    return (
      <Alert variant={linuxOnly ? 'warning' : 'destructive'} className="text-xs">
        <AlertDescription className="break-all">
          {linuxOnly ? t('sql.linuxOnly') : failure}
        </AlertDescription>
      </Alert>
    );
  }
  if (!snapshot) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  const accounts = tab === 'accounts';
  const backups = tab === 'archives';
  const matches = (values: string[]) =>
    values.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const rows = backups
    ? snapshot.archives
        .filter((a) => matches([a.name]))
        .map((a) => [a.name, formatBytes(a.size), formatTimestamp(a.modified)])
    : (accounts ? snapshot.accounts : snapshot.databases).filter(matches);
  const columns = backups
    ? [t('backups.fileName'), t('backups.size'), t('backups.time')]
    : accounts
      ? [
          t('runtime.username'),
          ...(pg ? [t('sql.access'), t('sql.expiry')] : [t('runtime.address'), t('sql.access')]),
        ]
      : [
          t('sql.database'),
          ...(pg
            ? [t('sql.owner'), t('sql.encoding'), t('backups.size')]
            : [t('sql.encoding'), t('sql.collation')]),
        ];
  const op = operation?.action;
  const actionSpec = instance.actions.find((a) => a.id === op);
  const typed = op === 'drop' || op === 'restore';
  const expected = op === 'drop' ? operation?.name : target;
  function button(action: Action, name = '') {
    if (!instance.actions.some((a) => a.id === action)) return null;
    return (
      <Button
        key={action}
        size="sm"
        disabled={busy}
        variant={name ? 'outline' : 'default'}
        className={action === 'drop' || action === 'revoke' ? 'text-destructive' : ''}
        onClick={() => {
          setTarget('');
          setConfirmation('');
          setOperation({ action, name });
        }}
      >
        {!name && <Plus weight="bold" />}
        {t(('sql.' + action) as `sql.${Action}`)}
      </Button>
    );
  }
  async function execute(form: HTMLFormElement) {
    if (!operation || !actionSpec || busy) return;
    const params = Object.fromEntries(new FormData(form).entries());
    setBusy(true);
    setOutput('');
    setTask(undefined);
    try {
      const result = await api.post<{ id: number }>(
        '/apps/installed/' + instance.install_id + '/operate',
        { action: operation.action, params },
      );
      if (!alive.current) return;
      setTask(result.id);
      setOperation(undefined);
      const done = await waitForTaskWithOutput(result.id, () => !alive.current, setOutput);
      if (!alive.current) return;
      if (done.outcome === 'success') toast.success(t('common.success'));
      else toast.error(done.outcome === 'timeout' ? t('sql.timeout') : t('apps.actionFailed'));
      if (done.output) setOutput(done.output);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      if (alive.current) {
        setBusy(false);
        reload((n) => n + 1);
      }
    }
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
              {t('sql.objects')} · {snapshot.databases.length}
            </TabsTrigger>
            <TabsTrigger value="accounts">
              {t('sql.accounts')} · {snapshot.accounts.length}
            </TabsTrigger>
            <TabsTrigger value="archives">
              {t('sql.archives')} · {snapshot.archives.length}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Input
          type="search"
          className="ml-auto max-w-52"
          placeholder={columns[0]}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {button(accounts ? 'user' : 'create')}
      </div>
      {accounts && snapshot.warning && (
        <p role="alert" className="text-xs text-destructive">
          {snapshot.warning}
        </p>
      )}
      {task && (
        <div className="rounded-md border bg-muted/40 p-3 text-xs">
          <div className="flex items-center justify-between">
            <Link to="/tasks" className="text-primary">
              {t('nav.tasks')} #{task} {busy && t('common.running')}
            </Link>
            {!busy && (
              <Button variant="ghost" size="xs" onClick={() => setTask(undefined)}>
                {t('common.close')}
              </Button>
            )}
          </div>
          {output && <pre className="mt-2 max-h-64 overflow-auto font-mono">{output}</pre>}
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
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
                colSpan={columns.length + 1}
                className="py-8 text-center text-muted-foreground"
              >
                {t('common.empty')}
              </TableCell>
            </TableRow>
          )}
          {rows.map((row) => (
            <TableRow key={row[0]}>
              {row.map((v, i) => (
                <TableCell key={i} className="max-w-72 truncate font-mono text-xs" title={v}>
                  {v}
                </TableCell>
              ))}
              <TableCell>
                <div className="flex flex-wrap justify-end gap-2">
                  {backups ? (
                    button('restore', row[0])
                  ) : (accounts ? safeUser(row[0]) : safeDb(row[0])) ? (
                    (accounts
                      ? (['grant', 'revoke', 'password'] as const)
                      : (['tables', 'dump', 'drop'] as const)
                    ).map((a) => button(a, row[0]))
                  ) : (
                    <span className="text-xs text-muted-foreground">{t('sql.unmanaged')}</span>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {operation && actionSpec && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!busy && !v) setOperation(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {t(('sql.' + operation.action) as `sql.${Action}`)} · {instance.app_name}
              </DialogTitle>
            </DialogHeader>
            <form
              className="grid gap-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault();
                void execute(e.currentTarget);
              }}
            >
              {op === 'restore' && <p className="text-muted-foreground">{t('sql.emptyTarget')}</p>}
              {op === 'drop' && <p className="text-destructive">{t('sql.dropHint')}</p>}
              {pg && (op === 'user' || op === 'grant' || op === 'revoke') && (
                <p>{t('sql.pgGrant')}</p>
              )}
              {actionSpec.fields?.map((f) => {
                const key = f.key;
                const selectDb =
                  key === 'database' &&
                  ['restore', 'grant', 'revoke', 'user'].includes(operation.action);
                const fixed =
                  !selectDb &&
                  !!operation.name &&
                  (key === 'user' || key === 'database' || key === 'archive');
                return (
                  <label key={key} className="grid gap-1.5">
                    {key === 'database'
                      ? t('sql.database')
                      : key === 'user'
                        ? t('runtime.username')
                        : key === 'archive'
                          ? t('backups.fileName')
                          : key === 'password'
                            ? t('runtime.password')
                            : key}
                    {selectDb ? (
                      <NativeSelect
                        required
                        name={key}
                        value={target}
                        onChange={(e) => {
                          setTarget(e.target.value);
                          setConfirmation('');
                        }}
                      >
                        <NativeSelectOption value="">{t('sql.selectTarget')}</NativeSelectOption>
                        {snapshot.databases
                          .filter((r) => safeDb(r[0]))
                          .map((r) => (
                            <NativeSelectOption value={r[0]} key={r[0]}>
                              {r[0]}
                            </NativeSelectOption>
                          ))}
                      </NativeSelect>
                    ) : (
                      <Input
                        name={key}
                        required={f.required}
                        readOnly={fixed}
                        defaultValue={fixed ? operation.name : undefined}
                        type={f.type === 'password' ? 'password' : 'text'}
                        autoComplete={f.type === 'password' ? 'new-password' : 'off'}
                        maxLength={key === 'user' ? 31 : key === 'database' ? 48 : undefined}
                      />
                    )}
                    {!fixed && !selectDb && (
                      <span className="text-xs text-muted-foreground">
                        {f.type === 'password' ? t('sql.passwordRule') : t('sql.nameRule')}
                      </span>
                    )}
                  </label>
                );
              })}
              {typed && expected && (
                <label className="grid gap-1.5">
                  {t('common.typeToConfirm', { text: expected })}
                  <Input
                    value={confirmation}
                    autoComplete="off"
                    onChange={(e) => setConfirmation(e.target.value)}
                  />
                </label>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setOperation(undefined)}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  type="submit"
                  variant={actionSpec.destructive ? 'destructive' : 'default'}
                  disabled={busy || (typed && (!expected || confirmation !== expected))}
                >
                  {t('common.confirm')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
