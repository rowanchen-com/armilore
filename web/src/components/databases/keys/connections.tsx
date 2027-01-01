import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { dbAddress, type DbProfile } from '@/lib/databases/profiles';

interface Profiles {
  profiles: DbProfile[];
  open: (profile: DbProfile) => void;
}

export function ProfileSwitch({
  profiles,
  open,
  current,
  disabled,
}: Profiles & {
  current?: string;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <NativeSelect
      size="sm"
      disabled={disabled}
      wrapperClassName="min-w-0 max-w-72"
      value={current ?? ''}
      aria-label={t('runtime.connectionName')}
      onChange={(event) => {
        const choice = profiles.find((p) => p.name === event.target.value);
        if (choice) open(choice);
      }}
    >
      {!current && (
        <NativeSelectOption disabled value="">
          {t('kv.keys')}
        </NativeSelectOption>
      )}
      {profiles.map((p) => (
        <NativeSelectOption key={p.name} value={p.name}>
          {p.name} · {dbAddress(p)}
          {p.username && ' · ' + p.username}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
