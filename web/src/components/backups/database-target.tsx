import { useEffect, useState, useId } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { AsyncButton } from '@/components/async-button';

export function DatabaseTarget({
  single = false,
  profile,
  database,
  onChange,
}: {
  single?: boolean;
  profile: string;
  database: string;
  onChange: (profile: string, database: string) => void;
}) {
  const { t } = useI18n();
  const choices = useId();
  const [profiles, setProfiles] = useState<{ name: string; engine: string }[]>([]);
  const [loaded, setLoaded] = useState<{ profile: string; names: string[] }>();
  useEffect(() => {
    let live = true;
    void api
      .get<{ name: string; engine: string }[]>('/database-profiles', true)
      .then((list) => {
        if (live) setProfiles(list.filter((p) => p.engine === 'mysql' || p.engine === 'postgres'));
      })
      .catch((e: unknown) => {
        if (live) toast.error(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, []);
  const names = loaded?.profile === profile ? loaded.names : [];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect
        required
        value={profile}
        wrapperClassName="w-44"
        aria-label={t('bk.profile')}
        onChange={(e) => onChange(e.target.value, '')}
      >
        <NativeSelectOption disabled value="">
          {t('bk.profile')}
        </NativeSelectOption>
        {profile && !profiles.some((p) => p.name === profile) && (
          <NativeSelectOption value={profile}>{profile}</NativeSelectOption>
        )}
        {profiles.map((p) => (
          <NativeSelectOption key={p.name} value={p.name}>
            {p.name} · {p.engine}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Input
        list={choices}
        value={database}
        disabled={!profile}
        aria-label={t('bk.single')}
        className="max-w-64 font-mono"
        placeholder={t(single ? 'bk.single' : 'bk.allDatabases')}
        onChange={(e) => onChange(profile, e.target.value)}
      />
      <datalist id={choices}>
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <AsyncButton
        type="button"
        size="sm"
        variant="outline"
        disabled={!profile}
        onClick={async () => {
          try {
            const result = await api.post<{ databases: string[] }>('/databases/ops/inventory', {
              profile,
            });
            const names = result.databases.filter(
              (n) =>
                ![
                  'mysql',
                  'information_schema',
                  'performance_schema',
                  'sys',
                  'template1',
                  'template0',
                ].includes(n.toLowerCase()),
            );
            setLoaded({ profile, names });
            if (!names.length) toast.info(t('common.empty'));
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      >
        {t('bk.listDatabases')}
      </AsyncButton>
      {names.length > 0 && (
        <NativeSelect
          aria-label={t('bk.single')}
          wrapperClassName="w-44"
          value={database}
          onChange={(e) => onChange(profile, e.target.value)}
        >
          <NativeSelectOption value="">
            {t(single ? 'bk.single' : 'bk.allDatabases')}
          </NativeSelectOption>
          {database && !names.includes(database) && (
            <NativeSelectOption value={database}>{database}</NativeSelectOption>
          )}
          {names.map((name) => (
            <NativeSelectOption key={name} value={name}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
    </div>
  );
}
