import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { PasswordInput } from '@/components/common/password-input';
import { serverRequest, type Server } from './server';
import { RefreshButton } from '@/components/common/refresh-button';

const roles = ['read', 'readWrite', 'dbAdmin', 'dbOwner'];
type User = { user: string; roles: { db: string; role: string }[] };
type Inventory = {
  databases: { name: string; bytes: number }[];
  archives: { database: string; id: string; time: number; bytes: number }[];
};

export function MongoDialog({ target, onClose }: { target: Server; onClose: () => void }) {
  const [busy, lock] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
    >
      <DialogContent drawer showCloseButton={!busy} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>MongoDB · {target.name}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <MongoDatabases target={target} onBusy={lock} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

export function MongoDatabases({
  target,
  revision = 0,
  onBusy,
}: {
  target: Server;
  revision?: number;
  onBusy?: (value: boolean) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [inventory, setInventory] = useState<Inventory>();
  const [db, select] = useState('');
  const [name, setName] = useState('');
  const [users, setUsers] = useState<User[]>();
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('readWrite');
  const [busy, lock] = useState(false);
  const [loading, setLoading] = useState(false);
  const [counter, refresh] = useState(0);
  const [error, setError] = useState('');
  const current = users?.find((row) => row.user === user);
  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      setLoading(true);
      setError('');
      setUsers(undefined);
      try {
        const list = await serverRequest<Inventory>(
          target,
          { action: 'mongo', change: { kind: 'list' } },
          abort.signal,
        );
        if (abort.signal.aborted) return;
        setInventory(list);
        if (db && list.databases.some((d) => d.name === db)) {
          const records = await serverRequest<User[]>(
            target,
            { action: 'mongo', change: { kind: 'users', database: db } },
            abort.signal,
          );
          if (!abort.signal.aborted) setUsers(records);
        } else if (db) select('');
      } catch (e) {
        if (!abort.signal.aborted) setError(errorMessage(e));
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => abort.abort();
  }, [target, revision, counter, db]);
  function reset() {
    setUser('');
    setPassword('');
    setRole('readWrite');
  }
  async function run(kind: string, database: string, archive?: string) {
    const critical = ['restore', 'role', 'password'].includes(kind);
    if (
      critical &&
      !(await confirm({
        title: kind === 'restore' ? t('sql.restoreArchive') : t('dbops.users'),
        description: kind === 'restore' ? t('sql.restoreHint') : t('sql.controlWarning'),
        typeToConfirm: kind === 'restore' ? database : user,
        destructive: true,
      }))
    )
      return;
    lock(true);
    onBusy?.(true);
    try {
      await serverRequest(target, {
        action: 'mongo',
        change: {
          kind,
          database,
          archive,
          confirmation: kind === 'restore' ? database : undefined,
          user: kind === 'role' || kind === 'password' || kind === 'add' ? user : undefined,
          previous: kind === 'role' ? current?.roles[0]?.role : undefined,
          role: kind === 'role' || kind === 'add' ? role : undefined,
          password: kind === 'add' || kind === 'password' ? password : undefined,
        },
      });
      toast.success(t('common.actionCompleted'));
      reset();
      setName('');
      if (kind === 'create' || kind === 'restore') select(database);
      refresh((n) => n + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      lock(false);
      onBusy?.(false);
    }
  }
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4 text-sm">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run('create', name);
        }}
      >
        <Input
          className="w-56 max-w-full"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={63}
          placeholder={t('sql.database')}
        />
        <Button
          type="submit"
          disabled={
            loading ||
            !/^[a-zA-Z0-9_-]{1,63}$/.test(name) ||
            /^(admin|config|local)$/i.test(name) ||
            inventory?.databases.some((d) => d.name === name)
          }
        >
          {t('dbops.createDb')}
        </Button>
        <RefreshButton compact loading={loading || busy} onClick={() => refresh((n) => n + 1)} />
      </form>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {inventory && (
        <div className="divide-y rounded-lg border">
          {!inventory.databases.length && (
            <p className="p-3 text-muted-foreground">{t('common.empty')}</p>
          )}
          {inventory.databases.map((d) => (
            <div key={d.name} className="flex flex-wrap items-center gap-2 p-3">
              <strong className="min-w-0 flex-1 truncate font-mono">{d.name}</strong>
              <span className="text-muted-foreground">{formatBytes(Number(d.bytes))}</span>
              <Button
                size="sm"
                type="button"
                variant={db === d.name ? 'secondary' : 'outline'}
                onClick={() => {
                  reset();
                  select(db === d.name ? '' : d.name);
                }}
              >
                {t('dbops.users')}
              </Button>
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void run('backup', d.name)}
              >
                {t('jobs.backup')}
              </Button>
            </div>
          ))}
        </div>
      )}
      {db && users && (
        <section className="space-y-3 rounded-lg border p-4">
          <h3 className="font-semibold">
            {db} · {t('dbops.users')}
          </h3>
          {users.map((row) => (
            <Button
              type="button"
              variant={current === row ? 'secondary' : 'ghost'}
              className="mr-2"
              size="sm"
              key={row.user}
              onClick={() => {
                setUser(row.user);
                setPassword('');
                setRole(row.roles[0]?.role ?? 'read');
              }}
            >
              {row.user} · {row.roles.map((r) => r.role).join(', ')}
            </Button>
          ))}
          <div className="grid gap-3 md:grid-cols-3">
            <label className="grid content-start gap-1">
              {t('dbops.username')}
              <Input
                value={user}
                autoComplete="off"
                maxLength={64}
                onChange={(e) => setUser(e.target.value)}
              />
            </label>
            <label className="grid content-start gap-1">
              {t('dbops.password')}
              <PasswordInput
                value={password}
                autoComplete="new-password"
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label className="grid content-start gap-1">
              {t('dbops.role')}
              <NativeSelect value={role} onChange={(e) => setRole(e.target.value)}>
                {roles.map((r) => (
                  <NativeSelectOption key={r} value={r}>
                    {r}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
          </div>
          <div className="flex gap-2">
            <Button
              disabled={!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(user) || !/^.{12,128}$/.test(password)}
              onClick={() => void run(current ? 'password' : 'add', db)}
            >
              {t(current ? 'sql.password' : 'sql.user')}
            </Button>
            {current && (
              <Button
                variant="outline"
                disabled={
                  current.roles.length !== 1 ||
                  current.roles[0].db !== db ||
                  current.roles[0].role === role
                }
                onClick={() => void run('role', db)}
              >
                {t('dbops.role')}
              </Button>
            )}
          </div>
        </section>
      )}
      {!!inventory?.archives.length && (
        <section className="space-y-2">
          <h3 className="font-semibold">mongodump</h3>
          {inventory.archives.map((a) => (
            <div
              className="flex flex-wrap items-center gap-3 rounded-lg border p-3"
              key={a.database + a.id}
            >
              <span className="mr-auto break-all font-mono">{a.database}</span>
              <span>{formatBytes(a.bytes)}</span>
              <span>{formatTimestamp(a.time)}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void run('restore', a.database, a.id)}
              >
                {t('sql.restoreArchive')}
              </Button>
            </div>
          ))}
        </section>
      )}
    </fieldset>
  );
}
