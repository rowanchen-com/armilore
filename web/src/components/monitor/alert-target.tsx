import { useId, useState, useCallback } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { RefreshButton } from '@/components/common/refresh-button';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { targetKind, Targets } from '@/lib/monitor/alerts';

interface Inventory {
  project: string[] | null;
  database: string[];
  app: string[];
  container: string[] | null;
  website: string[];
  website_expire: string[];
  cert_expire: string[];
}
const labels = {
  disk: 'mon.mount',
  device: 'mon.device',
  net: 'mon.interface',
  service: 'common.serviceUnit',
  project: 'mon.projectTarget',
  database: 'mon.databaseTarget',
  app: 'mon.appTarget',
  container: 'mon.containerTarget',
  website: 'mon.siteTarget',
  website_expire: 'mon.siteTarget',
  cert_expire: 'mon.certTarget',
} as const;

export function AlertTarget({
  kind,
  targets,
  value,
  onChange,
}: {
  kind: NonNullable<ReturnType<typeof targetKind>>;
  targets: Targets;
  value: string;
  onChange: (target: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [inventory, setInventory] = useState<Inventory>();
  const dynamic =
    kind === 'website' ||
    kind === 'project' ||
    kind === 'database' ||
    kind === 'app' ||
    kind === 'container' ||
    kind === 'website_expire' ||
    kind === 'cert_expire';
  const load = useCallback(
    async (read: PollFetcher) => {
      if (dynamic) setInventory(await read<Inventory>('/monitor/targets'));
    },
    [dynamic],
  );
  const { loading, loadError, refresh } = usePolling(load, { delayMs: 0, pollMs: 0 });
  const choices = Array.from(
    new Set(
      dynamic
        ? (inventory?.[kind] ?? [])
        : kind === 'net'
          ? targets.interfaces
          : kind === 'device'
            ? targets.devices
            : targets.disks,
    ),
  );
  return (
    <div className="min-w-0 space-y-1.5 sm:col-span-2">
      <Label htmlFor={id}>{t(labels[kind])}</Label>
      {kind === 'service' ? (
        <Input
          id={id}
          value={value}
          required
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          placeholder="sshd.service"
          pattern={String.raw`[a-zA-Z0-9@._][a-zA-Z0-9@._\-]*\.service`}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <div className="flex items-center gap-2">
          <NativeSelect
            id={id}
            value={value}
            wrapperClassName="min-w-0 flex-1"
            onChange={(e) => onChange(e.target.value)}
          >
            <NativeSelectOption value="">{t('mon.perTarget')}</NativeSelectOption>
            {value && !choices.includes(value) && (
              <NativeSelectOption value={value}>
                {value} · {t(dynamic && loading ? 'common.loading' : 'mon.unavailable')}
              </NativeSelectOption>
            )}
            {choices.map((target) => (
              <NativeSelectOption key={target} value={target}>
                {target}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {dynamic && <RefreshButton loading={loading} onClick={refresh} />}
        </div>
      )}
      {dynamic && (loadError || (!loading && !choices.length)) && (
        <p role="status" className="text-xs text-muted-foreground">
          {loadError || t(kind === 'website_expire' ? 'mon.siteExpiryHint' : 'mon.unavailable')}
        </p>
      )}
    </div>
  );
}
