import { useId } from 'react';
import { Plus, Trash } from '@phosphor-icons/react';

import { FormField } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { newStreamUpstream, streamNumberFields, validStreamNumber } from './site-stream';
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
  const id = useId();

  return (
    <div className="space-y-4">
      <FormField label={t('web.streamName')} htmlFor={`${id}-name`} required>
        <Input
          id={`${id}-name`}
          value={name}
          placeholder={t('web.streamNamePlaceholder')}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </FormField>
      <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
        <FormField
          label={t('web.streamPorts')}
          htmlFor={`${id}-ports`}
          required
          error={invalidPorts ? t('web.invalidStreamPorts') : undefined}
        >
          <Input
            id={`${id}-ports`}
            value={ports}
            inputMode="numeric"
            placeholder="3306, 5432"
            aria-invalid={invalidPorts}
            onChange={(event) => onPortsChange(event.target.value)}
          />
        </FormField>
        <FormField label={t('web.streamAlgorithm')} htmlFor={`${id}-algorithm`}>
          <NativeSelect
            id={`${id}-algorithm`}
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
      <UpstreamNodes {...{ algorithm, upstreams, onUpstreamsChange, invalidUpstreams }} />
    </div>
  );
}
export function UpstreamNodes({
  algorithm,
  upstreams,
  onUpstreamsChange,
  invalidUpstreams,
}: {
  algorithm: StreamAlgorithm | 'weighted';
  upstreams: StreamUpstream[];
  onUpstreamsChange: (items: StreamUpstream[]) => void;
  invalidUpstreams: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const patchUpstream = (index: number, patch: Partial<StreamUpstream>) =>
    onUpstreamsChange(
      upstreams.map((item, current) => (current === index ? { ...item, ...patch } : item)),
    );
  return (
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
          onClick={() => onUpstreamsChange([...upstreams, newStreamUpstream()])}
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
              wrapperClassName="w-28 shrink-0"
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
              onClick={() => onUpstreamsChange(upstreams.filter((_, current) => current !== index))}
            >
              <Trash />
            </Button>
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-4">
            {streamNumberFields.map((field) => {
              const { key, label, min, max } = field;
              const fieldId = `${id}-${index}-${key}`;
              const value = upstream[key];
              const invalid = !validStreamNumber(value, field);
              return (
                <FormField
                  key={key}
                  label={t(label)}
                  htmlFor={fieldId}
                  error={invalid ? `${min} – ${max}` : undefined}
                  errorId={`${fieldId}-error`}
                >
                  <div className="flex min-w-0">
                    <Input
                      id={fieldId}
                      type="number"
                      inputMode="numeric"
                      required
                      min={min}
                      max={max}
                      step={1}
                      className={key === 'fail_timeout' ? 'flex-1 rounded-r-none' : undefined}
                      value={Number.isNaN(value) ? '' : value}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? `${fieldId}-error` : undefined}
                      onChange={(event) =>
                        patchUpstream(index, { [key]: event.currentTarget.valueAsNumber })
                      }
                    />
                    {key === 'fail_timeout' && (
                      <NativeSelect
                        aria-label={t('web.streamFailTimeout')}
                        wrapperClassName="w-16 shrink-0"
                        className="rounded-l-none bg-muted pl-2"
                        value={upstream.fail_timeout_unit}
                        onChange={(event) =>
                          patchUpstream(index, {
                            fail_timeout_unit: event.target
                              .value as StreamUpstream['fail_timeout_unit'],
                          })
                        }
                      >
                        <NativeSelectOption value="s">s</NativeSelectOption>
                        <NativeSelectOption value="m">m</NativeSelectOption>
                        <NativeSelectOption value="h">h</NativeSelectOption>
                      </NativeSelect>
                    )}
                  </div>
                </FormField>
              );
            })}
          </div>
        </div>
      ))}
      {invalidUpstreams && (
        <p className="text-xs text-destructive">{t('web.invalidStreamUpstreams')}</p>
      )}
    </div>
  );
}
