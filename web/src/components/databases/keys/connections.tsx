import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { dbAddress, type DbProfile, type SqlProfile } from '@/lib/databases/profiles';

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

export function InstanceKeys({
  instance,
  profiles,
  open,
  create,
  disabled,
}: Profiles & {
  instance: InstalledAppInstance;
  create: (initial: SqlProfile) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const port = Number(instance.port);
  if (
    !instance.capabilities.includes('database.resp') ||
    instance.deployment !== 'standalone' ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return null;
  const matches = profiles.filter(
    (p) => p.engine === 'redis' && p.port === port && p.host === '127.0.0.1',
  );
  const name = profiles.some((p) => p.name === instance.name)
    ? instance.name + '-' + port
    : instance.name;
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-t pt-2">
      <span className="truncate font-mono text-xs text-muted-foreground" title={instance.name}>
        {instance.name} · {port}
      </span>
      {matches.length > 1 ? (
        <ProfileSwitch profiles={matches} open={open} disabled={disabled} />
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() =>
            matches.length
              ? open(matches[0])
              : create({ name, engine: 'redis', host: '127.0.0.1', port, username: '' })
          }
        >
          {t(matches.length ? 'kv.keys' : 'runtime.addConnection')}
        </Button>
      )}
    </div>
  );
}
