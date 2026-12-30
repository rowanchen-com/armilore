import { useId } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { useSqlProfiles } from '@/components/databases/use-sql-profiles';
import { AccountFields } from '@/components/databases/account-fields';
import { DatabaseTarget, SqlProfileSelect } from '@/components/databases/database-target';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { dbAddress } from '@/lib/databases/profiles';
import {
  databaseFields,
  newSiteAccount,
  type NewDatabase,
  type SiteDatabase,
} from './site-database';

export function SiteDatabaseFields({
  draft,
  domain,
  allowCreate,
  onChange,
}: {
  draft: SiteDatabase;
  domain: string;
  allowCreate: boolean;
  onChange: (item: SiteDatabase) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="space-y-3 rounded-md border border-border bg-muted/25 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{t('siteLink.database')}</Label>
        <NativeSelect
          id={id}
          value={draft?.mode ?? 'none'}
          wrapperClassName="w-auto max-w-full"
          onChange={(e) => {
            const mode = e.target.value;
            if (mode === 'new') onChange({ mode, charset: 'utf8mb4', account: newSiteAccount() });
            else if (mode === 'existing') onChange({ mode, profile: '', name: '' });
            else onChange(null);
          }}
        >
          <NativeSelectOption value="none">{t('siteLink.noDatabase')}</NativeSelectOption>
          <NativeSelectOption value="existing">{t('siteLink.useExisting')}</NativeSelectOption>
          {allowCreate && (
            <NativeSelectOption value="new">{t('dbops.createDb')}</NativeSelectOption>
          )}
        </NativeSelect>
      </div>
      {draft?.mode === 'existing' && (
        <>
          <DatabaseTarget
            single
            profile={draft.profile}
            database={draft.name}
            onChange={(profile, name, target) =>
              onChange({ mode: 'existing', profile, name, target })
            }
          />
          <p className="text-xs text-muted-foreground">{t('siteLink.explain')}</p>
        </>
      )}
      {draft?.mode === 'new' && (
        <NewDatabaseFields draft={draft} domain={domain} onChange={onChange} />
      )}
    </div>
  );
}

export function NewDatabaseFields({
  cloning = false,
  draft,
  domain,
  onChange,
}: {
  cloning?: boolean;
  draft: NewDatabase;
  domain: string;
  onChange: (item: NewDatabase) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const profiles = useSqlProfiles(!cloning);
  const { target, account } = draft;
  const { mysql, name, max, validName, suggested } = databaseFields(draft, domain);
  return (
    <>
      {!cloning && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <SqlProfileSelect
              {...profiles}
              profile={target?.name ?? ''}
              onChange={(next) =>
                onChange({ ...draft, target: next, account: account ? newSiteAccount(next) : null })
              }
            />
          </div>
          {!target && (
            <Button variant="link" className="h-auto px-0 py-0 text-xs" asChild>
              <Link to="/apps?group=database" target="_blank" rel="noopener noreferrer">
                {t('siteLink.installDatabase')}
              </Link>
            </Button>
          )}
        </>
      )}
      {target && (
        <>
          <div className="text-xs text-muted-foreground wrap-anywhere">
            {target.username} @ {dbAddress(target)}
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 content-start gap-1.5">
              {t('dbops.dbName')}
              <Input
                value={name}
                maxLength={max}
                aria-invalid={!!name && !validName}
                onChange={(e) => onChange({ ...draft, name: e.target.value })}
              />
              {!validName && (
                <span className="text-xs text-muted-foreground">
                  {t('dbops.nameRule', { max })}
                </span>
              )}
            </label>
            {mysql && !cloning && (
              <label className="grid content-start gap-1.5">
                {t('sql.encoding')}
                <NativeSelect
                  value={draft.charset}
                  onChange={(e) => onChange({ ...draft, charset: e.target.value })}
                >
                  {['utf8mb4', 'utf8', 'latin1'].map((c) => (
                    <NativeSelectOption key={c} value={c}>
                      {c}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <Label htmlFor={id}>{t('sql.user')}</Label>
            <Switch
              id={id}
              checked={!!account}
              onCheckedChange={(checked) =>
                onChange({ ...draft, account: checked ? newSiteAccount(target) : null })
              }
            />
          </div>
          {account && (
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <AccountFields
                profile={target}
                suggested={suggested}
                database={name}
                draft={account}
                onChange={(value) => onChange({ ...draft, account: value })}
              />
            </div>
          )}
          {!cloning && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('siteLink.createHint')}
            </p>
          )}
        </>
      )}
    </>
  );
}
