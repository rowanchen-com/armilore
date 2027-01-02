import { useEffect, useState } from 'react';
import { SqlProfileSelect } from '@/components/databases/database-target';
import { useSqlProfiles } from '@/components/databases/use-sql-profiles';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, errorMessage } from '@/lib/api';
import { dbAddress, engines, profileTarget, type SqlProfile } from '@/lib/databases/profiles';
import type { DatabaseSelection, InstanceSelection } from '@/lib/schedules/jobs';
import { instanceSource, matchesInstanceSource } from '@/lib/databases/instance';
import { useSqlInstances } from '@/components/databases/use-sql-instances';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

interface Props {
  value: DatabaseSelection[];
  onChange: (value: DatabaseSelection[]) => void;
}

export function DatabaseSetTarget({ value, onChange }: Props) {
  const { t } = useI18n();
  const { profiles, addProfile } = useSqlProfiles();
  const [focused, focus] = useState('');
  const current = value.find((entry) => entry.profile === focused) ?? value[0];
  function select(profile: SqlProfile) {
    focus(profile.name);
    if (!value.some((entry) => entry.profile === profile.name)) {
      onChange([...value, { ...profileTarget(profile), names: [], all: false }]);
    }
  }
  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
      <SqlProfileSelect
        profiles={profiles}
        profile={current?.profile ?? ''}
        onChange={select}
        addProfile={addProfile}
      />
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((entry) => (
            <Button
              type="button"
              size="xs"
              key={entry.profile}
              className="max-w-full"
              variant={current === entry ? 'secondary' : 'outline'}
              aria-pressed={current === entry}
              onClick={() => focus(entry.profile)}
            >
              <span className="truncate">{entry.profile}</span> ·{' '}
              {entry.all ? t('jobs.allDbs') : entry.names.length}
            </Button>
          ))}
        </div>
      )}
      {current && (
        <DatabaseChoices
          key={current.profile}
          entry={current}
          remove={() => {
            focus('');
            onChange(value.filter((row) => row !== current));
          }}
          update={(next) => onChange(value.map((row) => (row === current ? next : row)))}
        />
      )}
    </div>
  );
}

export function InstanceDatabaseTarget({
  value,
  changed,
  allowAll = true,
  onChange,
}: {
  value?: InstanceSelection | null;
  changed?: boolean;
  allowAll?: boolean;
  onChange: (value: InstanceSelection | null) => void;
}) {
  const { t } = useI18n();
  const { instances, error, refresh } = useSqlInstances();
  const source = value?.source;
  const current = instances?.find((app) => matchesInstanceSource(app, source));
  const missing = changed || (!!source && !!instances && !current);
  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
      <NativeSelect
        aria-label={t('sql.local')}
        value={current?.install_id ?? ''}
        disabled={!instances?.length}
        onChange={(e) => {
          const app = instances?.find((item) => item.install_id === Number(e.target.value));
          onChange(
            app?.sql_backup_engine
              ? { source: instanceSource(app, app.sql_backup_engine), all: false, names: [] }
              : null,
          );
        }}
      >
        <NativeSelectOption value="">
          {!instances && !error
            ? t('common.loading')
            : instances?.length
              ? t('jobs.pickInstance')
              : t('common.empty')}
        </NativeSelectOption>
        {instances?.map((app) => (
          <NativeSelectOption key={app.install_id} value={app.install_id}>
            {app.name} · {app.app_name} {app.version}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
          <Button type="button" size="xs" variant="link" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </p>
      )}
      {missing && source && (
        <p role="alert" className="text-xs text-destructive">
          {source.name} · {source.version} — {t('jobs.instanceChanged')}
        </p>
      )}
      {value && !missing && (
        <DatabaseChoices
          allowAll={allowAll}
          key={value.source.instance}
          entry={value}
          update={onChange}
        />
      )}
    </div>
  );
}

function DatabaseChoices<T extends DatabaseSelection | InstanceSelection>({
  entry,
  allowAll = true,
  remove,
  update,
}: {
  entry: T;
  allowAll?: boolean;
  remove?: () => void;
  update: (next: T) => void;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState('');
  const [generation, refresh] = useState(0);
  const [loaded, setLoaded] = useState<{
    names: string[];
    unsupported?: string[];
    error?: string;
  }>();
  const { names, all } = entry;
  const source = 'source' in entry ? entry.source : undefined;
  const profile = 'profile' in entry ? entry.profile : undefined;
  const expected = 'expected' in entry ? entry.expected : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<{ backup_names: string[]; backup_unsupported: string[] }>(
      source ? '/databases/' + source.instance + '/inventory' : '/databases/ops/inventory',
      source
        ? { signal }
        : {
            method: 'POST',
            signal,
            body: JSON.stringify({ profile, expected }),
          },
    )
      .then((data) => {
        if (!signal.aborted)
          setLoaded({ names: data.backup_names, unsupported: data.backup_unsupported });
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setLoaded({ names: [], error: errorMessage(err) });
      });
    return () => controller.abort();
  }, [source, profile, expected, generation]);
  const available = new Set(loaded?.names);
  const chosen = new Set(names);
  const search = filter.trim().toLowerCase();
  const matching = [...new Set([...available, ...names])].filter((name) =>
    name.toLowerCase().includes(search),
  );
  const visible = matching.filter((name) => available.has(name));
  const checked = visible.filter((name) => chosen.has(name)).length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-28 flex-1 wrap-anywhere">
          {expected ? (
            <>
              {engines[expected.engine].name} · {expected.username}@{dbAddress(expected)}
            </>
          ) : (
            source && (
              <>
                {engines[source.engine].name} · {source.name} #{source.instance}
              </>
            )
          )}
        </span>
        <Button
          type="button"
          size="xs"
          variant="link"
          disabled={!loaded}
          onClick={() => {
            setLoaded(undefined);
            refresh((g) => g + 1);
          }}
        >
          {t('common.refresh')}
        </Button>
        {remove && (
          <Button type="button" size="xs" variant="outline" onClick={remove}>
            {t('jobs.removeDbTarget')}
          </Button>
        )}
      </div>
      {allowAll && (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={all} onCheckedChange={(checked) => update({ ...entry, all: checked })} />
          {t('jobs.dynamicDbs')}
        </label>
      )}
      {loaded?.error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {loaded.error}
        </p>
      )}
      {!loaded && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('common.loading')}
        </p>
      )}
      {!all && (
        <>
          <Input
            type="search"
            aria-label={t('dbops.dbName')}
            placeholder={t('dbops.dbName')}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {visible.length > 0 && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <NativeInput
                type="checkbox"
                className="accent-primary"
                ref={(box) => {
                  if (box) box.indeterminate = checked > 0 && checked < visible.length;
                }}
                checked={checked === visible.length}
                onChange={(event) => {
                  const next = new Set(chosen);
                  for (const name of visible) {
                    if (event.target.checked) next.add(name);
                    else next.delete(name);
                  }
                  update({ ...entry, names: [...next] });
                }}
              />
              {t('jobs.dbSelectVisible', { count: visible.length })}
            </label>
          )}
          <div className="grid max-h-44 overflow-y-auto rounded-md border bg-background text-sm">
            {matching.map((name) => (
              <label
                key={name}
                className="flex cursor-pointer items-center gap-2 px-2 py-1.5 hover:bg-muted"
              >
                <NativeInput
                  type="checkbox"
                  className="accent-primary"
                  checked={chosen.has(name)}
                  onChange={(event) => {
                    update({
                      ...entry,
                      names: event.target.checked
                        ? [...names, name]
                        : names.filter((n) => n !== name),
                    });
                  }}
                />
                <span className="min-w-0 flex-1 font-mono wrap-anywhere">{name}</span>
                {loaded && !loaded.error && !available.has(name) && (
                  <span className="text-xs text-destructive">{t('jobs.dbMissing')}</span>
                )}
              </label>
            ))}
            {!matching.length && loaded && (
              <p className="p-3 text-center text-muted-foreground">{t('common.empty')}</p>
            )}
          </div>
        </>
      )}
      {!!loaded?.unsupported?.length && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {t('jobs.dbUnsupported', { names: loaded.unsupported.join(', ') })}
        </p>
      )}
      {all && loaded && !loaded.error && (
        <p className="text-xs text-muted-foreground">
          {t('jobs.dbPreview', { count: available.size })}
        </p>
      )}
    </>
  );
}
