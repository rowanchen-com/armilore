import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import type { SubmittedTask } from '@/lib/tasks/status';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { isLocalSql, canManageRecipe } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { dbAddress, type DbProfile } from '@/lib/databases/profiles';
import { sqlTarget, type SqlConnection } from '@/lib/databases/sql-diagnostics';
import { DatabaseImpact, type Impact } from './database-impact';
import type { TransferProps } from './sql-transfer';

type Review = Impact & {
  source: string;
  destination: string;
  source_version: string;
  destination_version: string;
  tables: number;
  used_bytes: number;
  revision: string;
};
type Destination = { id: string; label: string; connection: SqlConnection };
const endpoint = '/databases/ops/copy';

function address(host: string, port: number) {
  const key = host.toLowerCase();
  return (
    (key === '::1' || key === 'localhost' || key.startsWith('127.') ? 'localhost' : key) +
    ':' +
    port
  );
}

async function destinations(source: SqlConnection) {
  const [profiles, instances] = await Promise.all([
    api.get<DbProfile[]>('/database-profiles', true),
    api.get<InstalledAppInstance[]>('/apps/installed', true),
  ]);
  const engine = sqlTarget(source).postgres ? 'postgres' : 'mysql';
  const current =
    'profile' in source
      ? address(source.profile.host, source.profile.port)
      : address('localhost', Number(instances.find((i) => i.install_id === source.instance)?.port));
  const options: Destination[] = [];
  for (const item of instances) {
    if (
      !isLocalSql(item) ||
      !canManageRecipe(item) ||
      item.sql_copy_engine !== engine ||
      !item.runner_available ||
      ('instance' in source && source.instance === item.install_id) ||
      address('localhost', Number(item.port)) === current
    )
      continue;
    options.push({
      id: 'instance:' + item.install_id,
      label: item.name + ' · ' + item.app_name + ' #' + item.install_id,
      connection: { instance: item.install_id, engine },
    });
  }
  for (const profile of profiles) {
    if (
      profile.engine !== engine ||
      address(profile.host, profile.port) === current ||
      ('profile' in source && source.profile.name === profile.name)
    )
      continue;
    options.push({
      id: 'profile:' + profile.name,
      label: profile.name + ' · ' + dbAddress(profile),
      connection: { profile },
    });
  }
  return options;
}

export function SqlCopy(props: TransferProps) {
  const { database, busy, setBusy, onSubmitted } = props;
  const { t } = useI18n();
  const { target, postgres } = sqlTarget(props);
  const [options, setOptions] = useState<Destination[]>();
  const [loadError, setLoadError] = useState('');
  const [source] = useState<SqlConnection>(() =>
    'profile' in props
      ? { profile: props.profile }
      : { instance: props.instance, engine: props.engine },
  );
  const [id, setId] = useState('');
  const [name, setName] = useState(
    () => database.slice(0, 43).replace(/[^A-Za-z0-9_]/g, '_') + '_copy',
  );
  const [verifyRows, setVerifyRows] = useState(false);
  const [review, setReview] = useState<Review>();
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    destinations(source)
      .then((items) => {
        if (active) setOptions(items);
      })
      .catch((e: unknown) => {
        if (active) setLoadError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [source]);
  const choice = options?.find((o) => o.id === id)?.connection;
  const native = 'instance' in (choice ?? source);
  const valid = native
    ? /^[a-z][a-z0-9_]{0,47}$/.test(name)
    : /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) && name.length <= (postgres ? 63 : 64);
  function reset() {
    setReview(undefined);
    setError('');
    setConfirmation('');
  }
  async function submit() {
    if (busy || !valid || (id && !choice)) return;
    setBusy(true);
    setError('');
    const selection = {
      target,
      database,
      name,
      verify_rows: verifyRows,
      destination: choice ? sqlTarget(choice).target : null,
    };
    try {
      if (!review) {
        setReview(await api.post<Review>(endpoint + '/plan', selection, true));
        return;
      }
      if (confirmation === name)
        onSubmitted(
          await api.post<SubmittedTask>(
            endpoint,
            { selection, revision: review.revision, confirmation },
            true,
          ),
        );
    } catch (e) {
      reset();
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="space-y-4 text-sm">
        {!review ? (
          <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={busy}>
            <label className="grid min-w-0 gap-2">
              {t('dbCopy.server')}
              <NativeSelect
                value={id}
                onChange={(event) => {
                  setId(event.target.value);
                  reset();
                }}
              >
                <NativeSelectOption value="">{t('dbCopy.current')}</NativeSelectOption>
                {options?.map((option) => (
                  <NativeSelectOption key={option.id} value={option.id}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <label className="grid min-w-0 gap-2">
              {t('dbCopy.name')}
              <Input
                autoComplete="off"
                spellCheck={false}
                value={name}
                aria-invalid={!valid && !!name}
                onChange={(event) => {
                  setName(event.target.value);
                  reset();
                }}
              />
            </label>
            {!valid && name && (
              <p role="alert" className="text-destructive sm:col-span-full">
                {t(native ? 'dbCopy.nativeName' : 'dbCopy.profileName', {
                  count: native ? 48 : postgres ? 63 : 64,
                })}
              </p>
            )}
            {!options && !loadError && <Spinner />}
            {loadError && (
              <p role="alert" className="text-destructive sm:col-span-full">
                {loadError}
              </p>
            )}
          </fieldset>
        ) : (
          <DatabaseImpact busy={busy} review={review} bytes={review.used_bytes}>
            <dt className="text-muted-foreground">{t('dbCopy.source')}</dt>
            <dd className="break-all font-medium">
              {review.source} / {database} · {review.source_version} ·{' '}
              {t('sqlImport.tables', { count: review.tables })}
            </dd>
            <dt className="text-muted-foreground">{t('sqlImport.target')}</dt>
            <dd className="break-all font-medium">
              {review.destination} / {name} · {review.destination_version}
            </dd>
          </DatabaseImpact>
        )}
        <label className="flex items-start gap-2">
          <input
            className="mt-1 accent-primary"
            type="checkbox"
            checked={verifyRows}
            disabled={busy || !!review}
            onChange={(event) => {
              setVerifyRows(event.target.checked);
              reset();
            }}
          />
          <span>
            {t('dbCopy.verifyRows')}
            {verifyRows && (
              <span className="block mt-1 text-xs text-muted-foreground">{t('dbCopy.pause')}</span>
            )}
          </span>
        </label>
        <div className="space-y-1 leading-relaxed text-muted-foreground">
          <p>{t(postgres ? 'dbCopy.postgres' : 'dbCopy.mysql')}</p>
          <p>{t('dbCopy.scope')}</p>
        </div>
        {review && (
          <label className="grid gap-2 break-all">
            {t('common.typeToConfirm', { text: name })}
            <Input
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
            />
          </label>
        )}
        {error && (
          <p className="break-words text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        {review && (
          <Button variant="outline" disabled={busy} onClick={reset}>
            {t('common.edit')}
          </Button>
        )}
        <Button
          disabled={busy || !valid || !!(review && confirmation !== name)}
          onClick={() => void submit()}
        >
          {busy && <Spinner />}
          {t(review ? 'dbCopy.start' : 'dbCopy.review')}
        </Button>
      </DialogFooter>
    </>
  );
}
