import { useCallback, useEffect, useState } from 'react';
import { Gauge, HardDrive, SlidersHorizontal } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';

interface HostToolboxView {
  editable: boolean;
  hostname: string;
  timezone: string;
  swap_total: number;
  swap_used: number;
  sysctl: Record<string, string>;
}

const DEFAULT_SYSCTL_KEYS = [
  'vm.swappiness',
  'net.core.somaxconn',
  'net.ipv4.tcp_max_syn_backlog',
  'net.ipv4.ip_forward',
  'fs.file-max',
];

export function KernelSwapTab() {
  const { t } = useI18n();
  const [editable, setEditable] = useState(false);
  const [hostname, setHostname] = useState('');
  const [timezone, setTimezone] = useState('');
  const [swapTotal, setSwapTotal] = useState(0);
  const [swapUsed, setSwapUsed] = useState(0);
  const [swapMb, setSwapMb] = useState('2048');
  const [sysctl, setSysctl] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await api.get<HostToolboxView>('/toolbox/host');
      setEditable(res.editable);
      setHostname(res.hostname || '');
      setTimezone(res.timezone || '');
      setSwapTotal(res.swap_total || 0);
      setSwapUsed(res.swap_used || 0);
      setSysctl(res.sysctl || {});
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function saveHost() {
    try {
      await api.put('/toolbox/host', { hostname, timezone, sysctl });
      toast.success(t('common.save'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function applySwap(sizeMb: number) {
    try {
      await api.post('/toolbox/swap', { size_mb: sizeMb });
      toast.success(t('common.save'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const keys = Object.keys(sysctl).length > 0 ? Object.keys(sysctl) : DEFAULT_SYSCTL_KEYS;

  return (
    <div className="space-y-grid">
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
              <Label className="text-xs">{t('sysx.swapSizeMb')}</Label>
              <Input
                className="font-mono"
                type="number"
                min={0}
                max={65536}
                value={swapMb}
                onChange={(e) => setSwapMb(e.target.value)}
              />
            </div>
            <AsyncButton size="sm" disabled={!editable} onClick={() => applySwap(Number(swapMb) || 0)}>
              {t('sysx.applySwap')}
            </AsyncButton>
            <AsyncButton size="sm" variant="outline" disabled={!editable} onClick={() => applySwap(0)}>
              {t('sysx.disableSwap')}
            </AsyncButton>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <SlidersHorizontal className="size-4 text-primary" />
              {t('sysx.hostMeta')}
            </CardTitle>
            <AsyncButton size="sm" disabled={!editable} onClick={saveHost}>
              {t('common.save')}
            </AsyncButton>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">{t('sysx.hostname')}</Label>
              <Input className="font-mono" value={hostname} onChange={(e) => setHostname(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('sysx.timezone')}</Label>
              <Input
                className="font-mono"
                placeholder="Asia/Shanghai"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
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
          <AsyncButton size="sm" disabled={!editable} onClick={saveHost}>
            {t('sysx.applySysctl')}
          </AsyncButton>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {keys.map((k) => (
            <div key={k} className="space-y-1">
              <Label className="font-mono text-2xs text-muted-foreground">{k}</Label>
              <Input
                className="font-mono text-xs"
                value={sysctl[k] ?? ''}
                onChange={(e) => setSysctl((prev) => ({ ...prev, [k]: e.target.value }))}
              />
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
