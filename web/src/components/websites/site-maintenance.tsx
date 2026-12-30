import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import type { Maintenance } from './types';

interface Props {
  value: Maintenance;
  manual: boolean;
  fixed?: boolean;
  onChange: (value: Maintenance) => void;
}

export function SiteMaintenance({ value, manual, onChange, fixed }: Props) {
  const { t } = useI18n();
  const id = useId();
  const minutes = value.retry_minutes;
  return (
    <section className="grid gap-3 rounded-md border p-3">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={fixed ? undefined : id}>{t('maint.title')}</Label>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(manual ? 'maint.manual' : 'maint.summary')}
          </p>
        </div>
        {!fixed && (
          <Switch
            id={id}
            checked={value.enabled}
            disabled={manual && !value.enabled}
            onCheckedChange={(enabled) =>
              onChange({
                enabled,
                message: value.message.trim() || t('maint.default'),
                retry_minutes:
                  Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes : 15,
              })
            }
          />
        )}
      </div>
      {value.enabled && (
        <div className="grid gap-3 border-t pt-3 motion-safe:animate-in motion-safe:fade-in sm:grid-cols-[minmax(0,1fr)_10rem]">
          <label className="grid min-w-0 content-end gap-1.5 text-xs">
            {t('maint.message')}
            <Input
              maxLength={240}
              value={value.message}
              aria-invalid={!value.message.trim()}
              onChange={(e) => onChange({ ...value, message: e.target.value })}
            />
          </label>
          <label className="grid min-w-0 content-end gap-1.5 text-xs">
            {t('maint.retry')}
            <Input
              type="number"
              min={1}
              max={1440}
              step={1}
              value={minutes || ''}
              aria-invalid={!Number.isInteger(minutes) || minutes < 1 || minutes > 1440}
              onChange={(e) => onChange({ ...value, retry_minutes: Number(e.target.value) })}
            />
          </label>
          <p className="text-xs leading-relaxed text-muted-foreground sm:col-span-2">
            {t('maint.hint')}
          </p>
        </div>
      )}
    </section>
  );
}
