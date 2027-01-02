import { useId, useRef, useState } from 'react';
import { CheckCircle, PlugsConnected, WarningCircle } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { FormSection } from '@/components/common/form-section';
import { PasswordInput } from '@/components/common/password-input';
import { NativeInput } from '@/components/ui/native-input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogBody,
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
  validProfileName,
  validProfileHost,
  validProfileUsername,
  type Connection,
  type DbProfile,
  type DbTestResult,
  type SqlProfile,
} from '@/lib/databases/profiles';

interface Props {
  editing?: DbProfile;
  initial?: SqlProfile;
  engine?: Connection['engine'];
  onClose: () => void;
  sqlOnly?: boolean;
  onSaved: (profile: SqlProfile, createdAt: number) => void;
}

export function ProfileDialog({
  editing,
  initial,
  onClose,
  onSaved,
  sqlOnly,
  engine: defaultEngine = 'postgres',
}: Props) {
  const { t } = useI18n();
  const base = useId();
  const fields = useRef<HTMLFieldSetElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState<'save' | 'test'>();
  const preset = editing ?? initial;
  const [name, setName] = useState(preset?.name ?? '');
  const [connection, setConnection] = useState<Connection>(() =>
    preset
      ? connectionOf(preset)
      : {
          engine: defaultEngine,
          host: '127.0.0.1',
          port: engines[defaultEngine].port,
          username: engines[defaultEngine].username,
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
  const errors = {
    name: !validProfileName(name) && t('sql.invalidConnectionName'),
    host: !validProfileHost(current.host) && t('sql.invalidHost'),
    port:
      (!Number.isInteger(current.port) || current.port < 1 || current.port > 65535) &&
      t('apps.portRange'),
    username: !validProfileUsername(current) && t('sql.invalidUsername'),
    password: needsSecret && t('dbops.changed'),
  };
  type Field = keyof typeof errors;
  function showError(field: Field) {
    return (
      errors[field] && (field === 'password' || (field === 'name' ? attempt === 'save' : !!attempt))
    );
  }
  function fieldProps(field: Field) {
    return {
      id: base + field,
      'aria-invalid': !!showError(field),
      'aria-describedby': showError(field) ? base + field + '-error' : undefined,
    };
  }
  function errorHint(field: Field) {
    return showError(field) ? (
      <span id={base + field + '-error'} className="text-xs text-destructive">
        {errors[field]}
      </span>
    ) : null;
  }

  function changeTarget(patch: Partial<Connection>) {
    setConnection((old) => ({ ...old, ...patch }));
    setPassword('');
    setClear(false);
    setResult(undefined);
  }

  async function submit(test: boolean) {
    setAttempt(test ? 'test' : 'save');
    const invalid = (Object.keys(errors) as Field[]).find(
      (key) => errors[key] && (!test || key !== 'name'),
    );
    if (invalid) {
      fields.current?.querySelector<HTMLInputElement>('[id="' + base + invalid + '"]')?.focus();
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
      <DialogContent drawer className="max-w-xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {editing
              ? t('sql.editProfile')
              : t(sqlOnly ? 'siteLink.addConnection' : 'runtime.addRemoteDb')}
          </DialogTitle>
          <DialogDescription>{t('sql.profileOnly')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            saveButton.current?.click();
          }}
        >
          <DialogBody className="space-y-4">
            <FormSection>
              <fieldset
                ref={fields}
                disabled={busy}
                className="grid min-w-0 items-start gap-4 text-sm sm:grid-cols-2"
              >
                <label className="grid min-w-0 gap-1.5 font-medium">
                  {t('runtime.connectionName')}
                  <Input
                    {...fieldProps('name')}
                    autoFocus={!editing}
                    disabled={!!editing}
                    maxLength={128}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  {errorHint('name')}
                </label>
                <label className="grid min-w-0 gap-1.5 font-medium">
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
                      .filter(([key]) => !sqlOnly || key === 'mysql' || key === 'postgres')
                      .map(([value, item]) => (
                        <NativeSelectOption key={value} value={value}>
                          {item.name}
                        </NativeSelectOption>
                      ))}
                  </NativeSelect>
                </label>
                <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] items-start gap-3 sm:col-span-2 sm:grid-cols-[minmax(0,1fr)_8rem]">
                  <label className="grid min-w-0 gap-1.5 font-medium">
                    {t('runtime.address')}
                    <Input
                      {...fieldProps('host')}
                      autoFocus={!!editing}
                      value={connection.host}
                      onChange={(e) => changeTarget({ host: e.target.value })}
                      maxLength={253}
                      placeholder="127.0.0.1"
                    />
                    {errorHint('host')}
                  </label>
                  <label className="grid min-w-0 gap-1.5 font-medium">
                    {t('dbops.port')}
                    <Input
                      {...fieldProps('port')}
                      type="number"
                      className="font-mono tabular-nums"
                      value={connection.port || ''}
                      onChange={(e) => changeTarget({ port: Number(e.target.value) })}
                      min={1}
                      max={65535}
                    />
                    {errorHint('port')}
                  </label>
                </div>
                <label className="grid min-w-0 gap-1.5 font-medium">
                  {t('runtime.username')}
                  <Input
                    {...fieldProps('username')}
                    autoComplete="username"
                    value={connection.username}
                    maxLength={128}
                    placeholder={current.engine === 'redis' ? 'default' : undefined}
                    onChange={(e) => changeTarget({ username: e.target.value })}
                  />
                  {errorHint('username')}
                </label>
                <div className="grid min-w-0 gap-1.5">
                  <label htmlFor={base + 'password'} className="font-medium">
                    {t('runtime.password')}
                  </label>
                  <PasswordInput
                    {...fieldProps('password')}
                    autoComplete="new-password"
                    disabled={clear}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setResult(undefined);
                    }}
                  />
                  {errorHint('password')}
                </div>
                {editing && (
                  <div className="space-y-1.5 border-t border-border/70 pt-3 sm:col-span-2">
                    <label className="flex cursor-pointer items-center gap-2 font-medium select-none">
                      <NativeInput
                        type="checkbox"
                        className="size-4 shrink-0 accent-primary"
                        checked={clear}
                        onChange={(e) => {
                          setClear(e.target.checked);
                          setPassword('');
                          setResult(undefined);
                        }}
                      />
                      {t('sql.clear')}
                    </label>
                    {reuse && (
                      <p className="pl-6 text-xs text-muted-foreground">{t('sql.keepPassword')}</p>
                    )}
                  </div>
                )}
              </fieldset>
            </FormSection>
            {result && (
              <Alert role="status" variant={result.reachable ? 'success' : 'destructive'}>
                {result.reachable ? (
                  <CheckCircle aria-hidden weight="fill" />
                ) : (
                  <WarningCircle aria-hidden weight="fill" />
                )}
                <AlertDescription>
                  {result.reachable
                    ? t('sql.testSuccess', { ms: result.latency_ms })
                    : t('sql.testFailed', { error: result.error || t('dbops.unavailable') })}
                </AlertDescription>
              </Alert>
            )}
          </DialogBody>
          <DialogFooter className="bg-muted/20">
            <AsyncButton
              variant="outline"
              className="mr-auto"
              disabled={busy}
              onClick={() => submit(true)}
            >
              <PlugsConnected className="size-4" />
              {t('sql.testConnection')}
            </AsyncButton>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <AsyncButton ref={saveButton} disabled={busy} onClick={() => submit(false)}>
              {t('common.save')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
