import { useId, useState, type ReactNode } from 'react';
import { Eye, EyeSlash } from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { generateStrongPassword } from '@/lib/apps/fields';
import type { Connection } from '@/lib/databases/profiles';
import { validSqlPassword, accountValues, type AccountDraft } from '@/lib/databases/sql-account';

interface Props {
  profile: Connection;
  draft: AccountDraft;
  onChange: (value: AccountDraft) => void;
  suggested?: string;
  database: string;
  children?: ReactNode;
}

export function AccountFields({
  profile,
  draft,
  onChange,
  suggested = '',
  database,
  children,
}: Props) {
  const { t } = useI18n();
  const id = useId();
  const { username = suggested, password, source, address, privilege } = draft;
  const { max, reserved, validUser, validHost } = accountValues(profile, draft, suggested);
  const mysql = profile.engine === 'mysql';
  return (
    <>
      <label className="grid content-start gap-1.5 font-medium">
        {t('dbops.username')}
        <Input
          autoComplete="off"
          value={username}
          maxLength={max}
          onChange={(e) => onChange({ ...draft, username: e.target.value })}
          aria-invalid={!!username && !validUser}
        />
        <span className="text-xs font-normal text-muted-foreground">
          {reserved ? t('acct.reserved') : t('dbops.nameRule', { max })}
        </span>
      </label>
      <AccountPassword
        password={password}
        onChange={(password) => onChange({ ...draft, password })}
      />
      {mysql && (
        <div className="space-y-1.5 sm:col-span-2">
          <label htmlFor={id + '-source'} className="block font-medium">
            {t('dbops.host')}
          </label>
          <div className="flex flex-wrap gap-2">
            <NativeSelect
              id={id + '-source'}
              wrapperClassName="min-w-40 flex-1"
              value={source}
              onChange={(e) => onChange({ ...draft, source: e.target.value })}
            >
              <NativeSelectOption value="localhost">{t('sql.localHost')}</NativeSelectOption>
              <NativeSelectOption value="address">{t('dbops.source')}</NativeSelectOption>
              <NativeSelectOption value="%">{t('dbops.anyHost')}</NativeSelectOption>
            </NativeSelect>
            {source === 'address' && (
              <Input
                aria-label={t('dbops.source')}
                value={address}
                className="min-w-40 flex-1"
                maxLength={255}
                placeholder="192.0.2.10"
                onChange={(e) => onChange({ ...draft, address: e.target.value })}
                required
                aria-invalid={!validHost}
              />
            )}
          </div>
          {source === 'address' && !validHost && (
            <p className="text-xs text-destructive">{t('dbops.enterSource')}</p>
          )}
          {source === '%' && (
            <p role="alert" className="text-xs text-destructive">
              {t('dbops.anyWarning')}
            </p>
          )}
        </div>
      )}
      {children}
      {database && (
        <PrivilegeField
          privilege={privilege}
          onChange={(privilege) => onChange({ ...draft, privilege })}
        />
      )}
      {!mysql && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm leading-relaxed text-muted-foreground sm:col-span-2">
          {database && t('dbops.pgScope', { user: profile.username })} {t('dbops.pgPublic')}
        </p>
      )}
    </>
  );
}

export function AccountPassword({
  password,
  onChange,
  field,
}: {
  password: string;
  onChange: (value: string) => void;
  field?: { name: string; required?: boolean; pattern?: string; hint: string };
}) {
  const { t } = useI18n();
  const id = useId();
  const [visible, setVisible] = useState(false);
  const validPassword = field ? undefined : validSqlPassword(password);
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id + '-pass'} className="font-medium">
          {t('dbops.password')}
        </label>
        <button
          type="button"
          className="cursor-pointer text-xs font-medium text-primary hover:underline"
          onClick={() => onChange(generateStrongPassword(24))}
        >
          {t('apps.generatePassword')}
        </button>
      </div>
      <div className="flex items-center gap-1">
        <Input
          id={id + '-pass'}
          name={field?.name}
          required={field?.required}
          pattern={field?.pattern?.replaceAll('-]', '\\-]')}
          value={password}
          autoComplete="new-password"
          onDoubleClick={(event) => event.currentTarget.select()}
          type={visible ? 'text' : 'password'}
          aria-invalid={!!password && validPassword === false}
          onChange={(e) => onChange(e.target.value)}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('common.showPassword')}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeSlash /> : <Eye />}
        </Button>
        <CopyButton
          type="button"
          text={password}
          variant="ghost"
          size="icon-sm"
          disabled={!password}
        />
      </div>
      <p className="text-xs text-muted-foreground">{field?.hint ?? t('dbops.passwordRule')}</p>
    </div>
  );
}

export function PrivilegeField({
  privilege,
  onChange,
}: {
  privilege: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <label className="grid min-w-0 gap-1.5 font-medium">
      {t('sql.access')}
      <NativeSelect value={privilege} onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="readonly">{t('dbops.readonly')}</NativeSelectOption>
        <NativeSelectOption value="readwrite">{t('dbops.readwrite')}</NativeSelectOption>
        <NativeSelectOption value="all">{t('dbops.full')}</NativeSelectOption>
      </NativeSelect>
    </label>
  );
}
