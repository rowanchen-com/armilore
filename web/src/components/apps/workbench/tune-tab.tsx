import type { ReactNode } from 'react';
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
  restartRequired: boolean;
  scenarios: { id: string; label: string }[];
  canRecommend: boolean;
  changed: boolean;
  tuneGroups: TuneGroupDef[];
  activeTuneGroup: TuneGroupDef;
  tuneValues: Record<string, string>;
  sources: Record<string, string>;
  scenario: string;
  editable: boolean;
  isAdmin: boolean;
  savingTune: boolean;
  issue?: string;
  recommendation?: string;
  children?: ReactNode;
  onScenarioChange: (next: string) => void;
  onApplyPreset: () => void;
  onSaveTune: () => void;
  onSelectGroup: (groupId: string) => void;
  onChangeValue: (key: string, value: string) => void;
}

export function WorkbenchTuneTab({
  restartRequired,
  scenarios,
  canRecommend,
  changed,
  tuneGroups,
  activeTuneGroup,
  tuneValues,
  sources,
  scenario,
  editable,
  isAdmin,
  savingTune,
  issue,
  recommendation,
  children,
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
          {scenarios.length > 0 && (
            <NativeSelect
              aria-label={t('apps.workbench.scenario')}
              size="default"
              value={scenario}
              wrapperClassName="w-[180px]"
              onChange={(e) => onScenarioChange(e.target.value)}
            >
              {scenarios.map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {s.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
          {canRecommend && (
            <Button
              type="button"
              size="default"
              variant="outline"
              disabled={!isAdmin || !editable || savingTune}
              onClick={onApplyPreset}
            >
              <Sparkles className="size-3.5 text-primary" />
              {t('apps.workbench.generatePreset')}
            </Button>
          )}
          {recommendation && (
            <span className="text-sm text-muted-foreground">{recommendation}</span>
          )}
        </div>

        <Button
          type="button"
          size="default"
          disabled={!isAdmin || !editable || savingTune || !changed || !!issue}
          onClick={onSaveTune}
        >
          {savingTune ? <Spinner /> : <Save className="size-3.5" />}
          {t('apps.workbench.saveTune')}
        </Button>
      </div>

      {issue && (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {issue}
        </p>
      )}
      {restartRequired && (
        <p role="status" className="text-sm text-warning">
          {t('apps.workbench.restartRequired')}
        </p>
      )}

      {/* Sub-group Pills */}
      {!children && tuneGroups.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {tuneGroups.map((g) => (
            <button
              key={g.id}
              type="button"
              aria-pressed={g.id === activeTuneGroup.id}
              onClick={() => onSelectGroup(g.id)}
              className={cn(
                'cursor-pointer rounded-[6px] px-3 py-1.5 text-sm font-medium transition-colors',
                activeTuneGroup.id === g.id
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-subtle-foreground hover:text-foreground',
              )}
            >
              {g.label}
              <span className="ml-1.5 text-xs tabular-nums opacity-75">{g.fields.length}</span>
            </button>
          ))}
        </div>
      )}

      {/* Parameter Grid */}
      {children ?? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {activeTuneGroup.fields.map((field) => {
            const val = tuneValues[field.key] ?? '';
            const directive = field.directive || field.key;
            return (
              <div
                key={field.key}
                className={cn('min-w-0 space-y-1.5', field.type === 'textarea' && 'sm:col-span-2')}
              >
                <Label
                  htmlFor={'tune-' + field.key}
                  className="text-sm font-medium text-foreground wrap-anywhere"
                >
                  {field.label}
                </Label>
                {!field.label.includes(directive) && (
                  <code className="block text-xs text-muted-foreground wrap-anywhere">
                    {directive}
                  </code>
                )}
                {field.type === 'select' && field.options ? (
                  <NativeSelect
                    id={'tune-' + field.key}
                    value={val}
                    disabled={!isAdmin || !editable || savingTune}
                    className="font-mono text-sm"
                    onChange={(e) => onChangeValue(field.key, e.target.value)}
                  >
                    {!field.options.some((o) => o.value === val) && (
                      <NativeSelectOption value={val} disabled={!val}>
                        {val || '—'}
                      </NativeSelectOption>
                    )}
                    {field.options.map((o) => (
                      <NativeSelectOption key={o.value} value={o.value}>
                        {o.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                ) : field.type === 'textarea' ? (
                  <Textarea
                    id={'tune-' + field.key}
                    value={val}
                    rows={4}
                    disabled={!isAdmin || !editable || savingTune}
                    placeholder={field.placeholder}
                    onChange={(e) => onChangeValue(field.key, e.target.value)}
                    className="font-mono text-sm"
                  />
                ) : (
                  <Input
                    id={'tune-' + field.key}
                    type={field.type === 'password' ? 'password' : 'text'}
                    autoComplete={field.type === 'password' ? 'new-password' : undefined}
                    value={val}
                    disabled={!isAdmin || !editable || savingTune}
                    placeholder={field.placeholder}
                    onChange={(e) => onChangeValue(field.key, e.target.value)}
                    className="font-mono text-sm"
                  />
                )}
                {sources[field.key] && (
                  <p className="break-all text-xs text-muted-foreground">
                    {t('apps.workbench.settingSource')} <code>{sources[field.key]}</code>
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
