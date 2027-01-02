import { useEffect, useState } from 'react';
import { Eye, EyeSlash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeInput } from '@/components/ui/native-input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Dialog,
  DialogBody,
  DialogHeader,
  DialogContent,
  DialogPresence,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PasswordInput } from '@/components/common/password-input';
import { CopyButton } from '@/components/common/copy-button';
import { BackupWorkspace } from '@/components/backups/backup-workspace';
import { type Connection, dbAddress } from '@/lib/databases/profiles';
import { errorMessage } from '@/lib/api';
import { databaseEngine, serverRequest, type Server } from './server';

export function DatabaseTools({ target }: { target: Server }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {t('sql.connectionInfo')}
      </Button>
      <DialogPresence>
        {open && <Tools target={target} close={() => setOpen(false)} />}
      </DialogPresence>
    </>
  );
}

type Info = {
  connection: Connection;
  name: string;
  container: string | null;
  internal_port: number;
};
type Role = { name: string; oid: number; createdb: boolean; superuser: boolean };
type Document = { revision: string; content: string };

function Tools({ target, close }: { target: Server; close: () => void }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const engine = databaseEngine(target);
  const local = 'install_id' in target;
  const [tab, select] = useState('info');
  const [busy, lock] = useState(false);
  const [revision, bump] = useState(0);
  const [response, receive] = useState<{ tab: string; data?: unknown; error?: string }>();
  const [draft, edit] = useState<string>();
  const [secret, setSecret] = useState<string>();
  const [password, setPassword] = useState('');
  const [command, setCommand] = useState('');
  const [history, record] = useState<{ command: string; text: string }[]>([]);
  const [db, setDb] = useState('0');
  const tabs = new Map([['info', t('sql.connectionInfo')]]);
  if (engine !== 'mongodb') tabs.set('stats', t('common.status'));
  if (engine === 'postgres') {
    tabs.set('roles', t('dbops.role'));
    if (local) tabs.set('hba', 'pg_hba.conf');
  }
  if (engine === 'mysql' && local) tabs.set('slow', t('diag.slow'));
  if (engine === 'redis' && local) tabs.set('redis', 'redis-cli');
  if (local && (engine === 'redis' || engine === 'mongodb')) tabs.set('backup', t('nav.backups'));

  useEffect(() => {
    if (tab === 'redis' || tab === 'backup') return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const data = await serverRequest(target, { action: tab }, controller.signal);
        if (!controller.signal.aborted) receive({ tab, data });
      } catch (e) {
        if (!controller.signal.aborted) receive({ tab, error: errorMessage(e) });
      } finally {
        if (tab === 'stats' && !controller.signal.aborted) timer = window.setTimeout(load, 5000);
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [tab, target, revision]);
  const report = response?.tab === tab ? response : undefined;
  const doc = report?.data as Document | undefined;
  async function leave(next?: string) {
    if (busy || next === tab) return;
    if (
      (password || (draft != null && draft !== doc?.content)) &&
      !(await confirm({ title: t('fs.discard'), destructive: true }))
    )
      return;
    if (!next) {
      close();
      return;
    }
    edit(undefined);
    setSecret(undefined);
    setPassword('');
    receive(undefined);
    select(next);
  }
  async function run(op: Record<string, unknown>, confirmation?: string) {
    if (busy) return;
    if (
      confirmation &&
      !(await confirm({
        title: tabs.get(tab) ?? target.name,
        description: t('sql.controlWarning'),
        typeToConfirm: confirmation,
        destructive: true,
      }))
    )
      return;
    lock(true);
    try {
      const result = await serverRequest<{ password: string; text: string; truncated: boolean }>(
        target,
        op,
      );
      if (op.action === 'reveal') {
        setSecret(result.password);
        return;
      }
      if (op.action === 'redis') {
        record((h) =>
          [
            {
              command: 'DB' + db + ' › ' + command,
              text: result.text + (result.truncated ? ' …' : ''),
            },
            ...h,
          ].slice(0, 30),
        );
        setCommand('');
        return;
      }
      setSecret(undefined);
      setPassword('');
      edit(undefined);
      receive(undefined);
      bump((n) => n + 1);
      toast.success(t('common.changesSaved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      lock(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) void leave();
      }}
    >
      <DialogContent drawer showCloseButton={!busy} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {t('dbops.manage')} · {target.name}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div className="space-y-4 text-sm">
            <Tabs value={tab} onValueChange={(v) => void leave(v)}>
              <TabsList className="h-auto flex-wrap">
                {Array.from(tabs, ([id, label]) => (
                  <TabsTrigger disabled={busy} key={id} value={id}>
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {tab === 'backup' && local ? (
              <BackupWorkspace fixedApp={target} initialProject onBusyChange={lock} />
            ) : tab === 'redis' ? (
              <>
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (command.trim()) void run({ action: 'redis', command, db: Number(db) });
                  }}
                >
                  <NativeSelect
                    wrapperClassName="w-24"
                    value={db}
                    onChange={(e) => setDb(e.target.value)}
                    disabled={busy}
                  >
                    {Array.from({ length: 16 }, (_, i) => (
                      <NativeSelectOption key={i} value={String(i)}>
                        DB{i}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Input
                    className="min-w-0 flex-1 font-mono"
                    autoComplete="off"
                    disabled={busy}
                    placeholder="INFO memory"
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    maxLength={1024}
                  />
                  <Button type="submit" disabled={busy || !command.trim()}>
                    {t('common.confirm')}
                  </Button>
                </form>
                <p className="text-muted-foreground">
                  PING · INFO · DBSIZE · TIME · LASTSAVE · GET · TYPE · TTL · PTTL · EXISTS · STRLEN
                  · SCARD · LLEN · ZCARD · HLEN · HGET · ZSCORE · SISMEMBER
                </p>
                {history.map((h, i) => (
                  <div className="rounded-lg border p-3" key={i}>
                    <button
                      type="button"
                      className="font-mono break-all hover:underline"
                      onClick={() => setCommand(h.command.split(' › ').slice(1).join(' › '))}
                    >
                      {h.command}
                    </button>
                    <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap">{h.text}</pre>
                  </div>
                ))}
              </>
            ) : report?.error ? (
              <div role="alert" className="space-y-2 text-destructive">
                <p>{report.error}</p>
                <Button variant="outline" onClick={() => bump((n) => n + 1)}>
                  {t('common.refresh')}
                </Button>
              </div>
            ) : !report?.data ? (
              <p>{t('common.loading')}</p>
            ) : tab === 'info' ? (
              <>
                <ConnectionRows
                  info={report.data as Info}
                  secret={secret}
                  busy={busy}
                  toggle={() =>
                    secret == null ? void run({ action: 'reveal' }) : setSecret(undefined)
                  }
                />
                <div className="space-y-2 border-t pt-4">
                  <label className="grid gap-1.5 font-medium">
                    {t('sql.password')}
                    <PasswordInput
                      disabled={busy}
                      value={password}
                      autoComplete="new-password"
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  <p className="text-muted-foreground">{t('sql.passwordRule')}</p>
                  <Button
                    disabled={busy || !/^[a-zA-Z0-9_!@%+=.:-]{12,100}$/.test(password)}
                    onClick={() =>
                      void run(
                        { action: 'password', password, confirmation: target.name },
                        target.name,
                      )
                    }
                  >
                    {t('common.save')}
                  </Button>
                </div>
              </>
            ) : tab === 'stats' ? (
              <dl className="grid gap-3 sm:grid-cols-2">
                {Object.entries(report.data as Record<string, number>).map(([key, v]) => (
                  <div key={key} className="rounded-lg border p-3">
                    <dt className="truncate text-muted-foreground" title={key}>
                      {key}
                    </dt>
                    <dd className="mt-1 text-lg font-semibold tabular-nums">
                      {v.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : tab === 'roles' ? (
              <>
                <p className="text-muted-foreground">{t('sql.roleWarning')}</p>
                {(report.data as Role[]).map((r) => (
                  <RoleRow
                    key={r.oid}
                    row={r}
                    busy={busy}
                    save={(changes) =>
                      void run(
                        {
                          action: 'role',
                          user: r.name,
                          oid: r.oid,
                          confirmation: r.name,
                          ...changes,
                        },
                        r.name,
                      )
                    }
                  />
                ))}
                {!(report.data as Role[]).length && <p>{t('common.empty')}</p>}
              </>
            ) : (
              doc && (
                <>
                  <Textarea
                    spellCheck={false}
                    aria-label={tabs.get(tab)}
                    className="h-[50dvh] w-full rounded-lg border bg-muted/20 p-3 font-mono text-sm"
                    disabled={busy}
                    readOnly={tab === 'slow'}
                    value={draft ?? doc.content}
                    onChange={(e) => edit(e.target.value)}
                  />
                  {tab === 'slow' ? (
                    <div className="flex gap-2">
                      <Button variant="outline" disabled={busy} onClick={() => bump((n) => n + 1)}>
                        {t('common.refresh')}
                      </Button>
                      <Button
                        disabled={busy || !doc.content}
                        onClick={() =>
                          void run({ action: 'clear_slow', revision: doc.revision }, target.name)
                        }
                      >
                        {t('sql.clearSlow')}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      disabled={busy || !draft || draft === doc.content}
                      onClick={() =>
                        void run(
                          { action: 'save_hba', revision: doc.revision, content: draft },
                          target.name,
                        )
                      }
                    >
                      {t('common.save')}
                    </Button>
                  )}
                </>
              )
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function RoleRow({
  row,
  busy,
  save,
}: {
  row: Role;
  busy: boolean;
  save: (value: Pick<Role, 'superuser' | 'createdb'>) => void;
}) {
  const { t } = useI18n();
  const [superuser, setSuper] = useState(row.superuser);
  const [createdb, setCreate] = useState(row.createdb);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
      <strong className="mr-auto break-all">{row.name}</strong>
      <label className="flex items-center gap-2">
        <NativeInput
          type="checkbox"
          checked={superuser}
          onChange={(e) => setSuper(e.target.checked)}
          disabled={busy}
        />
        SUPERUSER
      </label>
      <label className="flex items-center gap-2">
        <NativeInput
          type="checkbox"
          checked={createdb}
          onChange={(e) => setCreate(e.target.checked)}
          disabled={busy}
        />
        CREATEDB
      </label>
      <Button
        size="sm"
        disabled={busy || (superuser === row.superuser && createdb === row.createdb)}
        onClick={() => save({ superuser, createdb })}
      >
        {t('common.save')}
      </Button>
    </div>
  );
}

function ConnectionRows({
  info,
  secret,
  busy,
  toggle,
}: {
  info: Info;
  secret?: string;
  busy: boolean;
  toggle: () => void;
}) {
  const { t } = useI18n();
  const c = info.connection;
  const address = dbAddress(c);
  const encode = encodeURIComponent;
  const password = secret == null ? '••••••••' : encode(secret);
  const auth = c.username || secret !== '' ? encode(c.username) + ':' + password + '@' : '';
  const uri =
    c.engine +
    '://' +
    auth +
    address +
    (c.engine === 'mongodb'
      ? '/admin'
      : c.engine === 'postgres'
        ? '/postgres'
        : c.engine === 'redis'
          ? '/0'
          : '/');
  const row = (label: string, text: string, privateData = false) => (
    <div className="grid min-w-0 gap-1 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]" key={label}>
      <dt className="py-1 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 font-mono break-all">{text || '—'}</span>
        {privateData && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('common.showPassword')}
            disabled={busy}
            onClick={toggle}
          >
            {secret == null ? <Eye /> : <EyeSlash />}
          </Button>
        )}
        <CopyButton
          text={text}
          size="icon-xs"
          variant="ghost"
          disabled={!text || (privateData && secret == null)}
        />
      </dd>
    </div>
  );
  return (
    <dl className="divide-y rounded-lg border px-3">
      {info.container && row(t('sql.containerEndpoint'), info.container + ':' + info.internal_port)}
      {row(t('runtime.address'), address)}
      {row(t('dbops.username'), c.username)}
      {row(t('dbops.password'), secret ?? '••••••••', true)}
      {row('URI', uri, true)}
    </dl>
  );
}
