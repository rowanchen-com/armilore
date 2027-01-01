import { useSqlProfiles } from './use-sql-profiles';
import { useState } from 'react';
import { toast } from 'sonner';
import { DialogPresence } from '@/components/ui/dialog';
import { api, errorMessage } from '@/lib/api';
import { profileTarget, type SqlProfile } from '@/lib/databases/profiles';
import { useI18n } from '@/hooks/use-i18n';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { ProfileDialog } from './profile-dialog';
import { AsyncButton } from '@/components/common/async-button';

export function DatabaseTarget({
  single = false,
  wholeInstance = false,
  profile,
  database,
  onChange,
}: {
  single?: boolean;
  wholeInstance?: boolean;
  profile: string;
  database: string;
  onChange: (profile: string, database: string, target: SqlProfile, whole: boolean) => void;
}) {
  const { t } = useI18n();
  const { profiles, addProfile } = useSqlProfiles();
  const [loaded, setLoaded] = useState<{ profile: string; names: string[] }>();
  const selected = profiles.find((p) => p.name === profile);
  const names = loaded?.profile === profile ? loaded.names : [];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SqlProfileSelect
        profiles={profiles}
        profile={profile}
        onChange={(p) => {
          setLoaded(undefined);
          onChange(p.name, '', p, false);
        }}
        addProfile={addProfile}
        allowAdd={single}
      />
      {!single && (
        <NativeSelect
          aria-label={t('bk.scopeDatabase')}
          wrapperClassName="w-48 max-w-full"
          disabled={!selected}
          value={wholeInstance ? 'instance' : 'named'}
          onChange={(event) => {
            if (selected) onChange(profile, '', selected, event.target.value === 'instance');
          }}
        >
          <NativeSelectOption value="named">{t('bk.byName')}</NativeSelectOption>
          <NativeSelectOption value="instance">{t('bk.instance')}</NativeSelectOption>
        </NativeSelect>
      )}
      {wholeInstance ? (
        <p className="basis-full text-xs text-muted-foreground">{t('bk.instanceHint')}</p>
      ) : names.length > 0 ? (
        <>
          <NativeSelect
            required
            wrapperClassName="w-64 max-w-full"
            disabled={!selected}
            value={database}
            aria-label={t('bk.single')}
            onChange={(e) => {
              if (selected) onChange(profile, e.target.value, selected, false);
            }}
          >
            <NativeSelectOption value="" disabled>
              {t('bk.single')}
            </NativeSelectOption>
            {database && !names.includes(database) && (
              <NativeSelectOption value={database} disabled>
                {database} · {t('jobs.dbMissing')}
              </NativeSelectOption>
            )}
            {names.map((name) => (
              <NativeSelectOption key={name} value={name}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button type="button" variant="outline" size="sm" onClick={() => setLoaded(undefined)}>
            {t('bk.manualName')}
          </Button>
        </>
      ) : (
        <>
          <Input
            required
            value={database}
            disabled={!selected}
            aria-label={t('bk.single')}
            className="max-w-64 font-mono"
            placeholder={t('bk.single')}
            onChange={(event) => {
              if (selected) onChange(profile, event.target.value, selected, false);
            }}
          />
          <AsyncButton
            type="button"
            size="sm"
            variant="outline"
            disabled={!selected}
            onClick={async () => {
              try {
                if (!selected) return;
                const { selectable: names } = await api.post<{ selectable: string[] }>(
                  '/databases/ops/inventory',
                  profileTarget(selected),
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
        </>
      )}
    </div>
  );
}

export function SqlProfileSelect({
  profiles,
  profile,
  onChange,
  addProfile,
  allowAdd = true,
}: {
  profiles: SqlProfile[];
  profile: string;
  onChange: (profile: SqlProfile) => void;
  addProfile: (p: SqlProfile) => void;
  allowAdd?: boolean;
}) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <NativeSelect
        required
        value={profile}
        wrapperClassName={allowAdd ? 'min-w-40 flex-1' : 'w-44'}
        aria-label={t('bk.profile')}
        onChange={(e) => {
          const next = profiles.find((item) => item.name === e.target.value);
          if (next) onChange(next);
        }}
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

      {allowAdd && (
        <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)}>
          {t('siteLink.addConnection')}
        </Button>
      )}
      <DialogPresence>
        {adding && (
          <ProfileDialog
            sqlOnly
            onClose={() => setAdding(false)}
            onSaved={(p) => {
              addProfile(p);
              onChange(p);
            }}
          />
        )}
      </DialogPresence>
    </>
  );
}
