import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import type { InstalledAppInstance } from '@/lib/apps/types';
import {
  accountValues,
  emptyAccount,
  sqlIdentifier,
  validSqlPassword,
} from '@/lib/databases/sql-account';
import { CredentialUsername } from '@/components/common/password-input';
import { AccountFields, AccountPassword, PrivilegeField } from './account-fields';
import type { Inventory, Selection } from './use-local-inventory';

interface Props {
  instance: InstalledAppInstance;
  snapshot: Inventory;
  operation: Selection;
  title: string;
  onChanged: (account: boolean, backupId?: number) => void;
  onClose: () => void;
}

export function LocalActionDialog({
  instance,
  snapshot,
  operation,
  title,
  onChanged,
  onClose,
}: Props) {
  const { t } = useI18n();
  const [target, setTarget] = useState('');
  const [charset, setCharset] = useState('utf8mb4');
  const [confirmation, setConfirmation] = useState('');
  const [withAccount, enable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(emptyAccount);
  const { action: op, name } = operation;
  const creating = op === 'create';
  const adding = (creating && withAccount) || op === 'user';
  const chooseDatabase = op === 'user' || op === 'grant' || op === 'revoke';
  const destructive = op === 'drop' || op === 'drop-user' || op === 'revoke';
  const database = op === 'drop' ? name : target.trim();
  const expected = op === 'revoke' ? database : name;
  const mysql = snapshot.mysql_accounts;
  const profile = { engine: mysql ? 'mysql' : 'postgres' } as const;
  const max = mysql ? 64 : 63;
  const taken =
    creating && snapshot.databases.some(([db]) => db.toLowerCase() === database.toLowerCase());
  const reserved =
    /^(mysql|sys|performance_schema|information_schema|template0|template1)$/i.test(database) ||
    (!mysql && database === 'postgres');
  const suggested = creating ? database.slice(0, mysql ? 32 : 63) : '';
  const account = accountValues(profile, draft, suggested, true);
  const { username, host, privilege, password } = account.body;
  const conflict =
    adding &&
    snapshot.accounts.some(
      ([user, from]) =>
        user === username && (!mysql || host?.toLowerCase() === from?.toLowerCase()),
    );
  const linked = adding && snapshot.linked_accounts.includes(username);
  const valid =
    (!creating || (sqlIdentifier(database, max) && !taken && !reserved)) &&
    (!chooseDatabase || !!database) &&
    (!adding || (account.valid && !conflict && !linked)) &&
    (op !== 'password' || validSqlPassword(password)) &&
    (!destructive || (!!expected && confirmation === expected));

  async function execute() {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const result = await api.post<true | { backup_id: number }>(
        '/databases/' + instance.install_id + '/change',
        {
          installed_at: instance.installed_at,
          change: {
            action: creating && withAccount ? 'provision' : op,
            database: database || undefined,
            charset: creating && mysql ? charset : undefined,
            user: adding ? username : op === 'drop' ? undefined : name || undefined,
            host: adding ? host : operation.host,
            privilege: adding || op === 'grant' ? privilege : undefined,
            password: adding || op === 'password' ? password : undefined,
            confirmation: destructive ? confirmation : undefined,
          },
        },
      );
      toast.success(title + ' · ' + t('apps.actionSuccess'));
      onChanged(!creating && op !== 'drop', result === true ? undefined : result.backup_id);
    } catch (error) {
      const message = errorMessage(error);
      if (creating && message.startsWith('database created, account setup incomplete:')) {
        toast.warning(t('acct.partial', { database }));
        onChanged(false);
      } else {
        toast.error(message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !busy && !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {title} · {instance.app_name} · {instance.name}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void execute();
          }}
        >
          <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm sm:grid-cols-2">
            {name && (
              <strong className="font-mono break-all sm:col-span-2">
                {name}
                {operation.host && '@' + operation.host}
              </strong>
            )}
            {creating && (
              <>
                <label className="grid content-start gap-1.5 font-medium">
                  {t('sql.database')}
                  <Input
                    required
                    autoFocus
                    value={target}
                    maxLength={max}
                    autoComplete="off"
                    aria-invalid={!!target && (taken || reserved || !sqlIdentifier(database, max))}
                    onChange={(e) => setTarget(e.target.value)}
                  />
                  <span
                    className={
                      taken || reserved
                        ? 'text-xs text-destructive'
                        : 'text-xs text-muted-foreground'
                    }
                  >
                    {taken
                      ? t('sql.exists')
                      : reserved
                        ? t('acct.reserved')
                        : t('dbops.nameRule', { max })}
                  </span>
                </label>
                <label className="grid content-start gap-1.5 font-medium">
                  {t('sql.encoding')}
                  {mysql ? (
                    <NativeSelect value={charset} onChange={(e) => setCharset(e.target.value)}>
                      {['utf8mb4', 'utf8', 'latin1'].map((c) => (
                        <NativeSelectOption key={c} value={c}>
                          {c}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  ) : (
                    <Input readOnly value="UTF8" />
                  )}
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border/80 bg-muted/25 px-3 py-2.5 font-medium select-none sm:col-span-2">
                  <NativeInput
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={withAccount}
                    onChange={(event) => enable(event.target.checked)}
                  />
                  {t('acct.alsoCreate')}
                </label>
              </>
            )}
            {chooseDatabase && (
              <label className="grid gap-1.5 font-medium sm:col-span-2">
                {t('sql.database')}
                <NativeSelect
                  required
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setConfirmation('');
                  }}
                >
                  <NativeSelectOption value="">
                    {t(snapshot.backup_names?.length ? 'sql.selectTarget' : 'acct.noDatabase')}
                  </NativeSelectOption>
                  {snapshot.backup_names?.map((db) => (
                    <NativeSelectOption value={db} key={db}>
                      {db}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            )}
            {adding && (
              <AccountFields
                profile={profile}
                ipOnly
                draft={draft}
                suggested={suggested}
                onChange={setDraft}
                database={database}
              >
                {(conflict || linked) && (
                  <p role="alert" className="text-sm text-destructive sm:col-span-2">
                    {t(linked ? 'acct.protected' : 'acct.exists')}
                  </p>
                )}
              </AccountFields>
            )}
            {op === 'grant' && (
              <>
                <PrivilegeField
                  privilege={privilege}
                  onChange={(privilege) => setDraft({ ...draft, privilege })}
                />
                <p className="text-muted-foreground sm:col-span-2">{t('acct.scope')}</p>
              </>
            )}
            {op === 'password' && (
              <div className="space-y-2 sm:col-span-2">
                <CredentialUsername value={name ?? ''} />
                <AccountPassword
                  password={password}
                  onChange={(password) => setDraft({ ...draft, password })}
                />
                <p className="text-muted-foreground">{t('acct.passwordHint')}</p>
              </div>
            )}
            {destructive && (
              <p className="text-destructive sm:col-span-2">
                {t(
                  op === 'drop'
                    ? 'dbRemoval.warning'
                    : op === 'revoke'
                      ? 'acct.revokeHint'
                      : 'acct.deleteHint',
                )}
              </p>
            )}
            {destructive && expected && (
              <label className="grid gap-1.5 font-medium sm:col-span-2">
                {t('common.typeToConfirm', { text: expected })}
                <Input
                  autoFocus
                  value={confirmation}
                  autoComplete="off"
                  onChange={(e) => setConfirmation(e.target.value)}
                />
              </label>
            )}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant={destructive ? 'destructive' : 'default'}
              disabled={busy || !valid}
            >
              {busy ? t('common.loading') : title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
