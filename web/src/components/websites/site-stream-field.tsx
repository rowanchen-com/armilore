import { Plus, Trash } from '@phosphor-icons/react';

import { FormField } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import type { StreamAlgorithm, StreamUpstream } from './types';

export function SiteStreamField({
  name,
  onNameChange,
  ports,
  onPortsChange,
  udp,
  onUdpChange,
  ipv6,
  onIpv6Change,
  algorithm,
  onAlgorithmChange,
  upstreams,
  onUpstreamsChange,
  invalidPorts,
  invalidUpstreams,
}: {
  name: string;
  onNameChange: (value: string) => void;
  ports: string;
  onPortsChange: (value: string) => void;
  udp: boolean;
  onUdpChange: (value: boolean) => void;
  ipv6: boolean;
  onIpv6Change: (value: boolean) => void;
  algorithm: StreamAlgorithm;
  onAlgorithmChange: (value: StreamAlgorithm) => void;
  upstreams: StreamUpstream[];
  onUpstreamsChange: (value: StreamUpstream[]) => void;
  invalidPorts: boolean;
  invalidUpstreams: boolean;
}) {
  const { t } = useI18n();
  const patchUpstream = (index: number, patch: Partial<StreamUpstream>) =>
    onUpstreamsChange(
      upstreams.map((item, current) => (current === index ? { ...item, ...patch } : item)),
    );
  return (
    <div className="space-y-4">
      <FormField label={t('web.streamName')} htmlFor="stream-name" required>
        <Input
          id="stream-name"
          value={name}
          placeholder={t('web.streamNamePlaceholder')}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </FormField>
      <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
        <FormField
          label={t('web.streamPorts')}
          htmlFor="stream-ports"
          required
          error={invalidPorts ? t('web.invalidStreamPorts') : undefined}
        >
          <Input
            id="stream-ports"
            value={ports}
            inputMode="numeric"
            placeholder="3306, 5432"
            aria-invalid={invalidPorts}
            onChange={(event) => onPortsChange(event.target.value)}
          />
        </FormField>
        <FormField label={t('web.streamAlgorithm')} htmlFor="stream-algorithm">
          <NativeSelect
            id="stream-algorithm"
            value={algorithm}
            onChange={(event) => onAlgorithmChange(event.target.value as StreamAlgorithm)}
          >
            <NativeSelectOption value="default">
              {t('web.streamAlgorithmDefault')}
            </NativeSelectOption>
            <NativeSelectOption value="round_robin">
              {t('web.streamAlgorithmRoundRobin')}
            </NativeSelectOption>
            <NativeSelectOption value="ip_hash">
              {t('web.streamAlgorithmIpHash')}
            </NativeSelectOption>
            <NativeSelectOption value="least_conn">
              {t('web.streamAlgorithmLeastConn')}
            </NativeSelectOption>
          </NativeSelect>
        </FormField>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-3 rounded-md border border-border/80 bg-muted/20 px-3 py-3">
        <label className="inline-flex min-h-control items-center gap-2 text-sm">
          <Switch aria-label={t('web.streamUdp')} checked={udp} onCheckedChange={onUdpChange} />
          {t('web.streamUdp')}
        </label>
        <label className="inline-flex min-h-control items-center gap-2 text-sm">
          <Switch aria-label={t('web.ipv6')} checked={ipv6} onCheckedChange={onIpv6Change} />
          {t('web.ipv6')}
        </label>
      </div>
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="font-medium text-foreground">{t('web.streamUpstreams')}</p>
            <p className="text-xs text-muted-foreground">{t('web.streamUpstreamsHint')}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={upstreams.length >= 64}
            onClick={() =>
              onUpstreamsChange([
                ...upstreams,
                {
                  server: '',
                  weight: 1,
                  strategy: 'primary',
                  max_fails: 3,
                  fail_timeout: 10,
                  fail_timeout_unit: 's',
                  max_conns: 0,
                },
              ])
            }
          >
            <Plus /> {t('web.streamAddUpstream')}
          </Button>
        </div>
        {upstreams.map((upstream, index) => (
          <div key={index} className="space-y-3 rounded-md border border-border/80 bg-card p-3">
            <div className="flex items-start gap-2">
              <Input
                className="min-w-0 flex-1 font-mono"
                value={upstream.server}
                placeholder="127.0.0.1:3306"
                aria-label={`${t('web.streamServer')} ${index + 1}`}
                aria-invalid={invalidUpstreams && !upstream.server.trim()}
                onChange={(event) => patchUpstream(index, { server: event.target.value })}
              />
              <NativeSelect
                aria-label={t('web.streamStrategy')}
                className="w-28"
                value={upstream.strategy}
                onChange={(event) =>
                  patchUpstream(index, {
                    strategy: event.target.value as StreamUpstream['strategy'],
                  })
                }
              >
                <NativeSelectOption value="primary">{t('web.streamPrimary')}</NativeSelectOption>
                <NativeSelectOption value="backup" disabled={algorithm === 'ip_hash'}>
                  {t('web.streamBackup')}
                </NativeSelectOption>
                <NativeSelectOption value="down">{t('web.streamDown')}</NativeSelectOption>
              </NativeSelect>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('common.delete')}
                disabled={upstreams.length <= 1}
                onClick={() =>
                  onUpstreamsChange(upstreams.filter((_, current) => current !== index))
                }
              >
                <Trash />
              </Button>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-4">
              <FormField label={t('web.streamWeight')}>
                <Input
                  type="number"
                  min={1}
                  value={upstream.weight}
                  onChange={(event) => patchUpstream(index, { weight: Number(event.target.value) })}
                />
              </FormField>
              <FormField label={t('web.streamMaxFails')}>
                <Input
                  type="number"
                  min={0}
                  value={upstream.max_fails}
                  onChange={(event) =>
                    patchUpstream(index, { max_fails: Number(event.target.value) })
                  }
                />
              </FormField>
              <FormField label={t('web.streamFailTimeout')}>
                <div className="flex min-w-0">
                  <Input
                    type="number"
                    min={1}
                    className="min-w-0 flex-1 rounded-r-none"
                    value={upstream.fail_timeout}
                    onChange={(event) =>
                      patchUpstream(index, { fail_timeout: Number(event.target.value) })
                    }
                  />
                  <NativeSelect
                    aria-label={t('web.streamFailTimeout')}
                    className="w-16 rounded-l-none bg-muted px-1"
                    value={upstream.fail_timeout_unit}
                    onChange={(event) =>
                      patchUpstream(index, {
                        fail_timeout_unit: event.target.value as 's' | 'm' | 'h',
                      })
                    }
                  >
                    <NativeSelectOption value="s">s</NativeSelectOption>
                    <NativeSelectOption value="m">m</NativeSelectOption>
                    <NativeSelectOption value="h">h</NativeSelectOption>
                  </NativeSelect>
                </div>
              </FormField>
              <FormField label={t('web.streamMaxConns')}>
                <Input
                  type="number"
                  min={0}
                  value={upstream.max_conns}
                  onChange={(event) =>
                    patchUpstream(index, { max_conns: Number(event.target.value) })
                  }
                />
              </FormField>
            </div>
          </div>
        ))}
        {invalidUpstreams && (
          <p className="text-xs text-destructive">{t('web.invalidStreamUpstreams')}</p>
        )}
      </div>
    </div>
  );
}
