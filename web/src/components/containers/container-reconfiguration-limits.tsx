import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import {
  resourceLimits,
  type ConfigDraft,
  type EditableConfig,
} from '@/lib/docker/reconfiguration';
import { OptionSection } from './container-options';

interface Props {
  current: NonNullable<EditableConfig['limits']>;
  fields: ConfigDraft['limits'];
  change: (fields: ConfigDraft['limits']) => void;
}

export function RebuildLimits({ current, fields, change }: Props) {
  const { t } = useI18n();
  return (
    <OptionSection title={t('containers.rebuildLimits')}>
      {resourceLimits.map(([key, label, min, max]) => {
        const field = fields[key] ?? { mode: 'keep', text: '' };
        const reset = t(
          key === 'cpu_shares' ? 'containers.defaultWeight' : 'containers.clearLimit',
        );
        const value =
          current[key] ||
          t(key === 'cpu_shares' ? 'containers.weightDefault' : 'containers.noLimit');
        return (
          <div
            key={key}
            className="grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]"
          >
            <div className="grid min-w-0 gap-0.5">
              <span>{t(label)}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{value}</span>
            </div>
            <NativeSelect
              aria-label={t(label)}
              value={field.mode}
              onChange={(event) => {
                const mode = event.target.value;
                if (mode === 'keep' || mode === 'set' || mode === 'remove')
                  change({ ...fields, [key]: { ...field, mode } });
              }}
            >
              <NativeSelectOption value="keep">{t('containers.unchanged')}</NativeSelectOption>
              <NativeSelectOption value="set">{t('containers.setLimit')}</NativeSelectOption>
              {current[key] > 0 && <NativeSelectOption value="remove">{reset}</NativeSelectOption>}
            </NativeSelect>
            {field.mode === 'set' && (
              <Input
                type="number"
                min={min}
                max={max}
                required
                step={key === 'cpus' ? 0.01 : 1}
                aria-label={t(label)}
                value={field.text}
                placeholder={min + '–' + max}
                onChange={(event) =>
                  change({ ...fields, [key]: { ...field, text: event.target.value } })
                }
              />
            )}
          </div>
        );
      })}
      {fields.memory?.mode === 'remove' && (
        <p className="text-xs text-muted-foreground">{t('containers.limitResetHint')}</p>
      )}
    </OptionSection>
  );
}
