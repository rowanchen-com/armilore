import { useRef, useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { FormSection } from '@/components/common/form-section';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { profileTarget, type DbProfile } from '@/lib/databases/profiles';
import {
  sqlIdentifier,
  accountValues,
  emptyAccount,
  type SqlAccount,
} from '@/lib/databases/sql-account';
import { AccountFields } from './account-fields';

interface Props {
  profile: DbProfile;
  existing: string[];
  users: SqlAccount[] | null;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onCancel: () => void;
  onCreated: (database: string, warning: string | null) => void;
}

export function RemoteDatabaseForm({
  profile,
  existing,
  users,
  busy,
  setBusy,
  onCancel,
  onCreated,
}: Props) {
  const { t } = useI18n();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState('');
  const [charset, setCharset] = useState('utf8mb4');
  const [withAccount, enable] = useState(true);
  const [draft, setDraft] = useState(emptyAccount);
  const mysql = profile.engine === 'mysql';
  const max = mysql ? 64 : 63;
  const database = name.trim();
  const duplicate = existing.includes(database);
  const reserved =
    /^(mysql|sys|performance_schema|information_schema|template0|template1)$/i.test(database) ||
    (!mysql && database === 'postgres');
  const validName = sqlIdentifier(database, max) && !duplicate && !reserved;
  const suggested = database.slice(0, mysql ? 32 : 63);
  const account = accountValues(profile, draft, suggested);
  const conflict = users?.some(
    (u) =>
      u.username === account.body.username &&
      (!mysql || u.host?.toLowerCase() === account.body.host?.toLowerCase()),
  );
  const valid = validName && (!withAccount || (account.valid && !conflict));
  async function save() {
    setBusy(true);
    try {
      const result = await api.post<{ created: string; account_error: string | null }>(
        '/databases/ops/create-db',
        {
          ...profileTarget(profile),
          expected_created_at: profile.created_at,
          database,
          charset: mysql ? charset : undefined,
          account: withAccount ? account.body : undefined,
        },
      );
      onCreated(result.created, result.account_error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submitButton.current?.click();
      }}
    >
      <FormSection>
        <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm sm:grid-cols-2">
          <label className="grid min-w-0 content-start gap-1.5 font-medium">
            {t('dbops.dbName')}
            <Input
              autoFocus
              className="font-mono"
              autoComplete="off"
              value={name}
              maxLength={max}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={!!name && !validName}
            />
            <span
              className={
                'text-xs font-normal ' +
                (name && !validName ? 'text-destructive' : 'text-muted-foreground')
              }
            >
              {duplicate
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
              <Input value="UTF8" readOnly />
            )}
          </label>
          <label className="flex cursor-pointer items-center gap-2 border-t border-border/70 pt-3 font-medium select-none sm:col-span-2">
            <NativeInput
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={withAccount}
              onChange={(e) => enable(e.target.checked)}
            />
            {t('acct.alsoCreate')}
          </label>
          {withAccount && (
            <AccountFields
              profile={profile}
              draft={draft}
              suggested={suggested}
              onChange={setDraft}
              database={database}
            >
              {conflict && (
                <p role="alert" className="text-sm text-destructive sm:col-span-2">
                  {t('acct.exists')}
                </p>
              )}
            </AccountFields>
          )}
        </fieldset>
      </FormSection>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <AsyncButton ref={submitButton} disabled={busy || !valid} onClick={save}>
          {t('dbops.createDb')}
        </AsyncButton>
      </DialogFooter>
    </form>
  );
}
