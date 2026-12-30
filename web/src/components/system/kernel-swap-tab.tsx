import { useCallback, useId, useState } from 'react';
import { Gauge, HardDrive, SlidersHorizontal } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { TimeZoneSelect } from '@/components/common/time-zone-select';
import { AsyncButton } from '@/components/common/async-button';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';

interface HostToolboxView {
  hostname: string;
  timezone: string;
  swap_total: number;
  swap_used: number;
  sysctl: Record<string, string>;
}

const DECIMAL = /^(0|[1-9]\d{0,19})$/;
export function KernelSwapTab() {
  const { locale, t } = useI18n();
  const field = useId();
  const [host, setHost] = useState<HostToolboxView>();
  const [hostEdits, setHostEdits] = useState<
    Partial<Pick<HostToolboxView, 'hostname' | 'timezone'>>
  >({});
  const [kernelEdits, setKernelEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [swapMb, setSwapMb] = useState('2048');
  const hostname = hostEdits.hostname ?? host?.hostname ?? '';
  const timezone = hostEdits.timezone ?? host?.timezone ?? '';
  const swapTotal = host?.swap_total ?? 0;
  const swapUsed = host?.swap_used ?? 0;
  const keys = Object.keys(host?.sysctl ?? {});
  const kernelChanges = Object.fromEntries(
    Object.entries(kernelEdits).filter(
      ([key, value]) => keys.includes(key) && host?.sysctl[key] !== value,
    ),
  );
  const settings = {
    hostname: hostname.trim() !== host?.hostname ? hostname.trim() : undefined,
    timezone: timezone !== host?.timezone ? timezone : undefined,
  };
  const readHost = useCallback(async (read: PollFetcher) => {
    const current = await read<HostToolboxView>('/toolbox/host');
    setHost(current);
  }, []);
  const hostPoll = usePolling(readHost, { pollMs: 0, delayMs: 0 });
  const editable = !!host && !saving && !hostPoll.loadError && !hostPoll.loading;

  async function syncClock() {
    try {
      const { unix, timezone: zone } = await api.post<{ unix: number; timezone: string }>(
        '/toolbox/time/sync',
        {},
      );
      const instant = new Date(unix * 1000);
      let stamp = instant.toISOString();
      try {
        stamp = instant.toLocaleString(locale, { timeZone: zone, timeZoneName: 'short' });
      } catch {
        /* Unknown host zone, show UTC. */
      }
      toast.success(t('sysx.synced'), { description: stamp });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function saveSettings(kernel: boolean) {
    setSaving(true);
    try {
      await api.put('/toolbox/host', kernel ? { sysctl: kernelChanges } : settings);
      // Only clear the submitted card. A failed refresh must not replay a successful PUT.
      setHost((previous) => {
        if (!previous) return previous;
        if (kernel) return { ...previous, sysctl: { ...previous.sysctl, ...kernelChanges } };
        return {
          ...previous,
          hostname: settings.hostname ?? previous.hostname,
          timezone: settings.timezone ?? previous.timezone,
        };
      });
      if (kernel) setKernelEdits({});
      else setHostEdits({});
      hostPoll.refresh();
      toast.success(t('common.save'));
    } finally {
      setSaving(false);
    }
  }

  async function applySwap(sizeMb: number) {
    setSaving(true);
    try {
      await api.post('/toolbox/swap', { size_mb: sizeMb });
      toast.success(t('common.save'));
      hostPoll.refresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-grid">
      {hostPoll.loadError && (
        <div role="alert" className="text-sm text-destructive">
          {hostPoll.loadError}
          <Button type="button" size="xs" variant="link" onClick={hostPoll.refresh}>
            {t('common.refresh')}
          </Button>
        </div>
      )}
      <div className="grid grid-cols-1 gap-grid lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <HardDrive className="size-4 text-primary" />
              {t('sysx.swapTitle')}
            </CardTitle>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {formatBytes(swapUsed)} / {formatBytes(swapTotal)}
            </span>
          </CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1 space-y-1">
              <Label className="text-xs" htmlFor={field + '-swap'}>
                {t('sysx.swapSizeMb')}
              </Label>
              <Input
                className="font-mono"
                id={field + '-swap'}
                type="number"
                min={1}
                max={65536}
                value={swapMb}
                onChange={(e) => setSwapMb(e.target.value)}
              />
            </div>
            <AsyncButton
              size="sm"
              disabled={!editable || !Number.isInteger(+swapMb) || +swapMb < 1 || +swapMb > 65536}
              confirm={{
                title: t('sysx.applySwap') + ' · ' + swapMb + ' MiB',
                description: t('tune.swapHint'),
              }}
              onClick={() => applySwap(Number(swapMb))}
            >
              {t('sysx.applySwap')}
            </AsyncButton>
            <AsyncButton
              size="sm"
              variant="outline"
              disabled={!editable}
              confirm={{
                title: t('sysx.disableSwap'),
                description: t('tune.swapHint'),
                destructive: true,
              }}
              onClick={() => applySwap(0)}
            >
              {t('sysx.disableSwap')}
            </AsyncButton>
            <Button asChild variant="link" size="sm">
              <Link to="?tab=storage#fstab">{t('sysx.fstabTitle')}</Link>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <SlidersHorizontal className="size-4 text-primary" />
              {t('sysx.hostMeta')}
            </CardTitle>
            <AsyncButton
              size="sm"
              disabled={
                !editable || settings.hostname === '' || (!settings.hostname && !settings.timezone)
              }
              onClick={() => saveSettings(false)}
            >
              {t('common.save')}
            </AsyncButton>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs" htmlFor={field + '-hostname'}>
                {t('sysx.hostname')}
              </Label>
              <Input
                className="font-mono"
                id={field + '-hostname'}
                value={hostname}
                disabled={!editable}
                maxLength={63}
                onChange={(e) => setHostEdits({ ...hostEdits, hostname: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <Label className="text-xs" htmlFor={field + '-timezone'}>
                  {t('sysx.timezone')}
                </Label>
                <AsyncButton
                  size="sm"
                  variant="outline"
                  disabled={!editable}
                  confirm={{ title: t('sysx.sync'), description: t('sysx.syncConfirm') }}
                  onClick={syncClock}
                >
                  {t('sysx.sync')}
                </AsyncButton>
              </div>
              <TimeZoneSelect
                id={field + '-timezone'}
                label={t('sysx.timezone')}
                disabled={!editable}
                value={timezone}
                onChange={(value) => setHostEdits({ ...hostEdits, timezone: value })}
                hostZone={host?.timezone}
              />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Gauge className="size-4 text-primary" />
            {t('sysx.sysctl')}
          </CardTitle>
          <AsyncButton
            size="sm"
            disabled={
              !editable ||
              !Object.keys(kernelChanges).length ||
              Object.values(kernelChanges).some((value) => !DECIMAL.test(value))
            }
            onClick={() => saveSettings(true)}
          >
            {t('sysx.applySysctl')}
          </AsyncButton>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {!keys.length && (
            <p className="text-sm text-muted-foreground">
              {t(host || hostPoll.loadError ? 'common.empty' : 'common.loading')}
            </p>
          )}
          {keys.map((k) => (
            <div key={k} className="space-y-1">
              <Label htmlFor={field + k} className="font-mono text-xs text-muted-foreground">
                {k}
              </Label>
              <Input
                className="font-mono text-xs"
                id={field + k}
                inputMode="numeric"
                disabled={!editable}
                maxLength={20}
                value={kernelEdits[k] ?? host?.sysctl[k] ?? ''}
                aria-invalid={k in kernelChanges && !DECIMAL.test(kernelChanges[k])}
                onChange={(e) => setKernelEdits({ ...kernelEdits, [k]: e.target.value })}
              />
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
