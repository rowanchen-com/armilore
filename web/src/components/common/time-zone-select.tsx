import { useCallback, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { browserZone } from '@/lib/format';

interface Zones {
  names: string[];
  host: string | null;
}

export function TimeZoneSelect({
  id,
  value,
  onChange,
  disabled,
  hostZone,
  label,
}: {
  id: string;
  value: string;
  onChange: (zone: string) => void;
  disabled?: boolean;
  hostZone?: string;
  label: string;
}) {
  const { t } = useI18n();
  const [zones, setZones] = useState<Zones>();
  const fetch = useCallback(async (read: PollFetcher) => {
    setZones(await read<Zones>('/toolbox/time/zones'));
  }, []);
  const { loadError, refresh } = usePolling(fetch, { pollMs: 0, delayMs: 0 });
  const local = browserZone();
  const host = hostZone ?? zones?.host;
  const options = useMemo(() => {
    const shortcuts = new Set([local, host, 'UTC'].filter((z): z is string => !!z));
    if (value && !zones?.names.includes(value)) shortcuts.add(value);
    const names = [...shortcuts, ...(zones?.names.filter((z) => !shortcuts.has(z)) ?? [])];
    return names.map((name) => (
      <NativeSelectOption key={name} value={name}>
        {[name, name === local && t('jobs.browserZone'), name === host && t('jobs.hostZone')]
          .filter(Boolean)
          .join(' · ')}
      </NativeSelectOption>
    ));
  }, [host, local, t, value, zones]);
  return (
    <div className="min-w-0 flex-1">
      <NativeSelect
        id={id}
        aria-label={label}
        value={value}
        disabled={disabled}
        required
        onChange={(e) => onChange(e.target.value)}
      >
        {!value && (
          <NativeSelectOption value="" disabled>
            {label}
          </NativeSelectOption>
        )}
        {options}
      </NativeSelect>
      {loadError && (
        <div role="alert" className="break-words text-xs text-destructive">
          {loadError}
          <Button type="button" size="xs" variant="link" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </div>
      )}
    </div>
  );
}
