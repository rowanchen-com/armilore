import { FloppyDisk as Save, Sparkle as Sparkles } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';
import type { TuneGroupDef } from './tune-schemas';

interface WorkbenchTuneTabProps {
  appId: string;
  isPhp: boolean;
  tuneGroups: TuneGroupDef[];
  activeTuneGroup: TuneGroupDef;
  tuneValues: Record<string, string>;
  scenario: string;
  editable: boolean;
  isAdmin: boolean;
  savingTune: boolean;
  onScenarioChange: (next: string) => void;
  onApplyPreset: () => void;
  onSaveTune: () => void;
  onSelectGroup: (groupId: string) => void;
  onChangeValue: (key: string, value: string) => void;
}

export function WorkbenchTuneTab({
  appId,
  isPhp,
  tuneGroups,
  activeTuneGroup,
  tuneValues,
  scenario,
  editable,
  isAdmin,
  savingTune,
  onScenarioChange,
  onApplyPreset,
  onSaveTune,
  onSelectGroup,
  onChangeValue,
}: WorkbenchTuneTabProps) {
  const { t } = useI18n();

  return (
    <div className="space-y-4">
      {/* Preset Recommendation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-border bg-muted/40 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {(isPhp || ['redis', 'valkey'].includes(appId) || appId === 'postgresql') && (
            <NativeSelect
              aria-label={t('apps.native.scenario')}
              size="default"
              value={scenario}
              wrapperClassName="w-[180px]"
              onChange={(e) => onScenarioChange(e.target.value)}
            >
              {isPhp ? (
                <>
                  <NativeSelectOption value="50">{t('tune.wordpress')}</NativeSelectOption>
                  <NativeSelectOption value="80">{t('tune.laravel')}</NativeSelectOption>
                  <NativeSelectOption value="128">{t('tune.heavy')}</NativeSelectOption>
                </>
              ) : ['redis', 'valkey'].includes(appId) ? (
                <>
                  <NativeSelectOption value="cache">{t('tune.cache')}</NativeSelectOption>
                  <NativeSelectOption value="mixed">{t('tune.mixed')}</NativeSelectOption>
                  <NativeSelectOption value="persistent">{t('tune.persistent')}</NativeSelectOption>
                </>
              ) : (
                <>
                  <NativeSelectOption value="ssd">SSD</NativeSelectOption>
                  <NativeSelectOption value="nvme">NVMe</NativeSelectOption>
                  <NativeSelectOption value="hdd">HDD</NativeSelectOption>
                </>
              )}
            </NativeSelect>
          )}
          <Button
            type="button"
            size="default"
            variant="outline"
            disabled={!isAdmin}
            onClick={onApplyPreset}
          >
            <Sparkles className="size-3.5 text-primary" />
            {t('apps.native.generatePreset')}
          </Button>
        </div>

        <Button
          type="button"
          size="default"
          disabled={!isAdmin || !editable || savingTune}
          onClick={onSaveTune}
        >
          {savingTune ? <Spinner /> : <Save className="size-3.5" />}
          {t('apps.native.saveTune')}
        </Button>
      </div>

      {/* Sub-group Pills */}
      <div className="flex flex-wrap gap-1.5">
        {tuneGroups.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => onSelectGroup(g.id)}
            className={cn(
              'cursor-pointer rounded-[6px] px-3 py-1.5 text-sm font-medium transition-colors',
              activeTuneGroup.id === g.id
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-subtle-foreground hover:text-foreground',
            )}
          >
            {g.label}
          </button>
        ))}
      </div>

      {/* Parameter Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {activeTuneGroup.fields.map((field) => {
          const val = tuneValues[field.key] ?? '';
          return (
            <div
              key={field.key}
              className={cn('space-y-1.5', field.type === 'textarea' && 'sm:col-span-2')}
            >
              <Label className="text-sm font-medium text-foreground">{field.label}</Label>
              {field.type === 'select' && field.options ? (
                <NativeSelect
                  value={val}
                  disabled={!isAdmin || !editable || savingTune}
                  className="font-mono text-sm"
                  onChange={(e) => onChangeValue(field.key, e.target.value)}
                >
                  {!field.options.some((o) => o.value === val) && val !== '' && (
                    <NativeSelectOption value={val}>{val}</NativeSelectOption>
                  )}
                  {field.options.map((o) => (
                    <NativeSelectOption key={o.value} value={o.value}>
                      {o.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              ) : field.type === 'textarea' ? (
                <Textarea
                  value={val}
                  rows={4}
                  disabled={!isAdmin || !editable || savingTune}
                  placeholder={field.placeholder}
                  onChange={(e) => onChangeValue(field.key, e.target.value)}
                  className="font-mono text-sm"
                />
              ) : (
                <Input
                  type={field.type === 'password' ? 'password' : 'text'}
                  value={val}
                  disabled={!isAdmin || !editable || savingTune}
                  placeholder={field.placeholder}
                  onChange={(e) => onChangeValue(field.key, e.target.value)}
                  className="font-mono text-sm"
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
