import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, errorMessage } from '@/lib/api';
import { profileTarget, type DbProfile } from '@/lib/databases/profiles';
import { validSqlPassword, accountName, type SqlAccount } from '@/lib/databases/sql-account';
import { AccountPassword, PrivilegeField } from './account-fields';

const scopes = {
  database: 'sql.database',
  schema: 'acct.schema',
  tables: 'sql.tables',
  sequences: 'acct.sequences',
  future_tables: 'acct.futureTables',
  future_sequences: 'acct.futureSequences',
} as const;

type Grant = { scope: keyof typeof scopes; privilege: string; objects: number };
type Change =
  | { action: 'password'; password: string }
  | { action: 'login'; enable: boolean }
  | { action: 'drop'; confirmation: string }
  | { action: 'grant'; database: string; privilege: string }
  | { action: 'revoke'; database: string; confirmation: string };

interface Props {
  profile: DbProfile;
  user: SqlAccount;
  databases: string[];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onChanged: () => void;
}

function request<T>(
  profile: DbProfile,
  user: SqlAccount,
  operation: string | Change,
  signal?: AbortSignal,
) {
  const { username, host, role_id } = user;
  const path = typeof operation === 'string' ? 'access' : 'change';
  return apiRequest<T>('/databases/ops/accounts/' + path, {
    method: 'POST',
    signal,
    body: JSON.stringify({
      target: profileTarget(profile),
      created_at: profile.created_at,
      account: { username, host, role_id },
      operation,
    }),
  });
}

export function RemoteAccountEditor({ profile, user, databases, busy, setBusy, onChanged }: Props) {
  const { t } = useI18n();
  const label = accountName(user);
  const [tab, setTab] = useState('access');
  const [database, setDatabase] = useState(databases[0] ?? '');
  const [password, setPassword] = useState('');
  const [privilege, setPrivilege] = useState('readonly');
  const [generation, reload] = useState(0);
  const [report, receive] = useState<{
    database: string;
    generation: number;
    grants?: Grant[];
    error?: string;
  }>();
  const current =
    report?.database === database && report.generation === generation ? report : undefined;
  const title = profile.name + ' · ' + label;
  useEffect(() => {
    if (!database || tab !== 'access') return;
    const controller = new AbortController();
    const { signal } = controller;
    void request<Grant[]>(profile, user, database, signal)
      .then((grants) => {
        if (!signal.aborted) receive({ database, generation, grants });
      })
      .catch((err: unknown) => {
        if (!signal.aborted) receive({ database, generation, error: errorMessage(err) });
      });
    return () => controller.abort();
  }, [database, profile, user, tab, generation]);

  async function change(operation: Change) {
    setBusy(true);
    try {
      await request<boolean>(profile, user, operation);
      toast.success(t('common.success'));
      if (operation.action === 'grant' || operation.action === 'revoke') {
        reload((n) => n + 1);
        setPrivilege('readonly');
      } else onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <Tabs
        value={tab}
        onValueChange={(v) => {
          if (!busy) setTab(v);
        }}
      >
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="access">{t('sql.access')}</TabsTrigger>
          <TabsTrigger value="password">{t('sql.password')}</TabsTrigger>
          <TabsTrigger value="account">{t('acct.status')}</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'access' &&
        (database ? (
          <fieldset disabled={busy} className="min-w-0 space-y-3 text-sm">
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="grid min-w-0 gap-1.5">
                {t('sql.database')}
                <NativeSelect
                  value={database}
                  onChange={(e) => {
                    setDatabase(e.target.value);
                    setPrivilege('readonly');
                    reload((n) => n + 1);
                  }}
                >
                  {databases.map((db) => (
                    <NativeSelectOption key={db} value={db}>
                      {db}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              <PrivilegeField privilege={privilege} onChange={setPrivilege} />
            </div>
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium">{t('acct.direct')}</span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!current}
                  onClick={() => reload((n) => n + 1)}
                >
                  {t('common.refresh')}
                </Button>
              </div>
              {!current ? (
                <div role="status" className="flex items-center gap-2">
                  <Spinner />
                  {t('common.loading')}
                </div>
              ) : current.error ? (
                <p role="alert" className="text-destructive">
                  {current.error}
                </p>
              ) : !current.grants?.length ? (
                <p className="text-muted-foreground">{t('acct.none')}</p>
              ) : (
                (Object.keys(scopes) as (keyof typeof scopes)[]).map((scope) => {
                  const rows = current.grants?.filter((g) => g.scope === scope);
                  return rows?.length ? (
                    <div key={scope} className="flex flex-wrap items-baseline gap-1.5">
                      <span className="w-28 text-xs text-muted-foreground">{t(scopes[scope])}</span>
                      {rows.map((row) => (
                        <Badge key={row.privilege} variant="outline" className="font-mono">
                          {row.privilege}
                          {row.objects > 1 && ' × ' + row.objects}
                        </Badge>
                      ))}
                    </div>
                  ) : null;
                })
              )}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('acct.scope')}{' '}
              {profile.engine === 'postgres' && t('dbops.pgScope', { user: profile.username })}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <AsyncButton
                variant="outline"
                className="text-destructive"
                disabled={busy || !current?.grants?.length}
                confirm={{
                  title: t('sql.revoke') + ' · ' + database,
                  description: title + ' · ' + t('acct.revokeHint'),
                  typeToConfirm: database,
                  destructive: true,
                  confirmText: t('sql.revoke'),
                }}
                onClick={() => change({ action: 'revoke', database, confirmation: database })}
              >
                {t('sql.revoke')}
              </AsyncButton>
              <AsyncButton
                disabled={busy || !current?.grants}
                confirm={{
                  title: t('sql.grant') + ' · ' + database,
                  description:
                    title +
                    ' · ' +
                    t(
                      privilege === 'all'
                        ? 'dbops.full'
                        : privilege === 'readwrite'
                          ? 'dbops.readwrite'
                          : 'dbops.readonly',
                    ),
                  confirmText: t('sql.grant'),
                }}
                onClick={() => change({ action: 'grant', database, privilege })}
              >
                {t('sql.grant')}
              </AsyncButton>
            </div>
          </fieldset>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">{t('acct.noDatabase')}</p>
        ))}
      {tab === 'password' && (
        <fieldset disabled={busy} className="space-y-4 text-sm">
          <AccountPassword password={password} onChange={setPassword} />
          <div className="flex justify-end">
            <AsyncButton
              disabled={busy || !validSqlPassword(password)}
              confirm={{
                title: t('sql.password'),
                description: title + ' · ' + t('acct.passwordHint'),
                confirmText: t('sql.password'),
              }}
              onClick={() => change({ action: 'password', password })}
            >
              {t('sql.password')}
            </AsyncButton>
          </div>
        </fieldset>
      )}
      {tab === 'account' && (
        <div className="divide-y rounded-md border px-4 text-sm">
          {user.login != null && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="min-w-40 flex-1">
                <div className="font-medium">{t(user.login ? 'acct.allowed' : 'acct.locked')}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {t('acct.loginHint')}
                </p>
              </div>
              <AsyncButton
                variant="outline"
                disabled={busy}
                confirm={{
                  title: t(user.login ? 'acct.lock' : 'acct.unlock'),
                  description: title,
                  destructive: user.login,
                }}
                onClick={() => change({ action: 'login', enable: !user.login })}
              >
                {t(user.login ? 'acct.lock' : 'acct.unlock')}
              </AsyncButton>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 py-4">
            <p className="min-w-40 flex-1 text-xs leading-relaxed text-muted-foreground">
              {t('acct.deleteHint')}
            </p>
            <AsyncButton
              variant="outline"
              className="text-destructive"
              disabled={busy}
              confirm={{
                title: t('acct.drop'),
                description: title + ' · ' + t('acct.deleteHint'),
                typeToConfirm: label,
                destructive: true,
                confirmText: t('acct.drop'),
              }}
              onClick={() => change({ action: 'drop', confirmation: label })}
            >
              {t('acct.drop')}
            </AsyncButton>
          </div>
        </div>
      )}
    </div>
  );
}
