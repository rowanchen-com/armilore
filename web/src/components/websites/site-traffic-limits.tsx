import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import type { TrafficLimits } from './types';
import { limitError, limitFields, trafficLimits } from './site-traffic';

interface Props {
  value: TrafficLimits;
  onChange: (next: TrafficLimits) => void;
}

export function SiteTrafficLimits({ value, onChange }: Props) {
  const { t } = useI18n();
  const id = useId();
  const error = limitError(value);
  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-center justify-between">
        <Label className="text-xs font-semibold" htmlFor={id}>
          {t('wb.limits')}
        </Label>
        <Switch
          id={id}
          checked={value.enabled}
          onCheckedChange={(enabled) =>
            onChange(enabled || !error ? { ...value, enabled } : trafficLimits())
          }
        />
      </div>
      {value.enabled && (
        <>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {limitFields.map(({ key, label, max }) => {
              const current = value[key];
              const invalid = !Number.isInteger(current) || current < 0 || current > max;
              return (
                <label key={key} className="grid min-w-0 content-start gap-1.5 text-xs">
                  {t(label)}
                  <Input
                    type="number"
                    min={0}
                    max={max}
                    step={1}
                    inputMode="numeric"
                    className="tabular-nums"
                    value={current || ''}
                    placeholder="0"
                    aria-invalid={invalid || (key === 'burst' && error === 'wb.needRate')}
                    onChange={(e) => onChange({ ...value, [key]: Number(e.target.value) })}
                  />
                  {invalid && <span className="text-destructive">0 – {max}</span>}
                </label>
              );
            })}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('wb.limitHint')}</p>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {t(error)}
            </p>
          )}
        </>
      )}
    </div>
  );
}
