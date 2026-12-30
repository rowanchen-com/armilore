import { useState } from 'react';
import { PlugsConnected } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import {
  connectionOf,
  engines,
  probeConnection,
  type Connection,
  type DbProfile,
  type DbTestResult,
  type SqlProfile,
} from '@/lib/databases/profiles';

interface Props {
  editing?: DbProfile;
  initial?: SqlProfile;
  onClose: () => void;
  sqlOnly?: boolean;
  onSaved: (profile: SqlProfile, createdAt: number) => void;
}

export function ProfileDialog({ editing, initial, onClose, onSaved, sqlOnly }: Props) {
  const { t } = useI18n();
  const source = editing ?? initial;
  const [name, setName] = useState(source?.name ?? '');
  const [connection, setConnection] = useState<Connection>(() =>
    source
      ? connectionOf(source)
      : {
          engine: 'postgres',
          host: '127.0.0.1',
          port: engines.postgres.port,
          username: engines.postgres.username,
        },
  );
  const [password, setPassword] = useState('');
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DbTestResult>();
  const current = connectionOf(connection);
  const changed =
    editing &&
    (editing.host !== current.host ||
      editing.port !== current.port ||
      editing.username !== current.username ||
      editing.engine !== current.engine);
  const reuse = editing && !changed && !password && !clear;
  const needsSecret = changed && !password && !clear;
  const invalid =
    !current.host ||
    (current.engine !== 'redis' && !current.username) ||
    !Number.isInteger(current.port) ||
    current.port < 1 ||
    current.port > 65535;

  function changeTarget(patch: Partial<Connection>) {
    setConnection((old) => ({ ...old, ...patch }));
    setPassword('');
    setClear(false);
    setResult(undefined);
  }

  async function submit(test: boolean) {
    if (invalid || needsSecret || (!test && !name.trim())) {
      toast.error(t(needsSecret ? 'dbops.changed' : 'sql.invalid'));
      return;
    }
    setBusy(true);
    try {
      if (test) {
        setResult(undefined);
        setResult(
          await probeConnection(
            current,
            reuse && editing ? { profile: editing.name } : { password },
          ),
        );
      } else {
        const saved = await api.post<{ created_at: number }>('/database-profiles', {
          name: name.trim(),
          ...current,
          edit: !!editing,
          expected: editing && connectionOf(editing),
          password: reuse ? undefined : password,
        });
        toast.success(t('dbops.saved'));
        onClose();
        onSaved({ name: name.trim(), ...current }, saved.created_at);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {editing
              ? t('sql.editProfile')
              : t(sqlOnly || initial ? 'siteLink.addConnection' : 'runtime.addRemoteDb')}
          </DialogTitle>
          <DialogDescription>{t('sql.profileOnly')}</DialogDescription>
        </DialogHeader>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
          <label className="grid gap-1.5">
            {t('runtime.connectionName')}
            <Input
              disabled={!!editing}
              maxLength={128}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="grid gap-1.5">
            {t('runtime.engine')}
            <NativeSelect
              value={connection.engine}
              onChange={(e) => {
                const engine = e.target.value as Connection['engine'];
                changeTarget({
                  engine,
                  port: engines[engine].port,
                  username: engines[engine].username,
                });
              }}
            >
              {Object.entries(engines)
                .filter(([key]) => !sqlOnly || key !== 'redis')
                .map(([value, item]) => (
                  <NativeSelectOption key={value} value={value}>
                    {item.name}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3 sm:col-span-2">
            <label className="grid gap-1.5">
              {t('runtime.address')}
              <Input
                value={connection.host}
                onChange={(e) => changeTarget({ host: e.target.value })}
                maxLength={253}
                placeholder="127.0.0.1"
              />
            </label>
            <label className="grid gap-1.5">
              {t('dbops.port')}
              <Input
                type="number"
                value={connection.port || ''}
                onChange={(e) => changeTarget({ port: Number(e.target.value) })}
                min={1}
                max={65535}
              />
            </label>
          </div>
          <label className="grid gap-1.5">
            {t('runtime.username')}
            <Input
              autoComplete="off"
              value={connection.username}
              maxLength={128}
              placeholder={current.engine === 'redis' ? 'default' : undefined}
              onChange={(e) => changeTarget({ username: e.target.value })}
            />
          </label>
          <label className="grid gap-1.5">
            {t('runtime.password')}
            <Input
              type="password"
              autoComplete="new-password"
              disabled={clear}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setResult(undefined);
              }}
            />
          </label>
          {editing && (
            <div className="space-y-2 sm:col-span-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={clear}
                  onChange={(e) => {
                    setClear(e.target.checked);
                    setPassword('');
                    setResult(undefined);
                  }}
                />
                {t('sql.clear')}
              </label>
              {needsSecret ? (
                <p className="text-destructive">{t('dbops.changed')}</p>
              ) : (
                reuse && <p className="text-muted-foreground">{t('sql.keepPassword')}</p>
              )}
            </div>
          )}
        </fieldset>
        {result && (
          <p
            role="status"
            className={`mt-3 text-sm ${result.reachable ? 'text-foreground' : 'text-destructive'}`}
          >
            {result.reachable
              ? t('sql.testSuccess', { ms: result.latency_ms })
              : t('sql.testFailed', { error: result.error || t('dbops.unavailable') })}
          </p>
        )}
        <DialogFooter className="flex-wrap">
          <AsyncButton
            variant="outline"
            className="mr-auto"
            disabled={busy}
            onClick={() => submit(true)}
          >
            <PlugsConnected className="size-4" />
            {t('sql.testConnection')}
          </AsyncButton>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton disabled={busy} onClick={() => submit(false)}>
            {t('common.save')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
