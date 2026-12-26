import { useId, useState } from 'react';
import {
  Eye,
  EyeSlash as EyeOff,
  GitDiff as GitCompareArrows,
  ArrowCounterClockwise as RotateCcw,
  Sparkle as Sparkles,
} from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import {
  actionFieldOptions,
  generateStrongPassword,
  pickLocalized,
  type AppActionField,
  type AppPackage,
  type ContainerAdvancedConfig,
  type HostLimits,
} from '@/lib/app-catalog';
import { cn } from '@/lib/utils';

interface ManifestFieldsProps {
  app: AppPackage;
  fields: AppActionField[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  disabled?: boolean;
  /** Optional list of field keys to omit (e.g. when represented by another control). */
  hiddenKeys?: readonly string[];
}

export function ManifestFields({
  app,
  fields,
  values,
  onChange,
  disabled = false,
  hiddenKeys = [],
}: ManifestFieldsProps) {
  const { locale, t } = useI18n();
  const idPrefix = useId();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  const visibleFields = fields.filter((f) => !hiddenKeys.includes(f.key));
  if (visibleFields.length === 0) return null;

  return (
    <div className="space-y-4">
      {visibleFields.map((field) => {
        const inputId = `${idPrefix}-${field.key}`;
        const label =
          field.key === 'extensions' && 'profile' in values
            ? t('apps.extraPhp')
            : pickLocalized(field.label, locale, field.key);
        const hint = field.hint ? pickLocalized(field.hint, locale, '') : '';
        const value = values[field.key] ?? '';
        const options = actionFieldOptions(app, field);
        const useSelect = field.type === 'select' && options.length > 0;
        const isPassword = field.type === 'password';
        const tagInput = field.key === 'tag' && field.type === 'text' && app.versions.length > 0;
        const showChoices =
          useSelect &&
          field.required &&
          options.length <= 3 &&
          !['tag', 'version', 'build', 'profile'].includes(field.key);
        const showPwd = Boolean(revealed[field.key]);
        if (field.key === 'build' && options.includes('source') && options.includes('prebuilt')) {
          const fast = value === 'prebuilt' || value === 'auto';
          return (
            <fieldset key={field.key} disabled={disabled} className="min-w-0 space-y-2">
              <legend className="text-sm font-medium">{label}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(['source', 'prebuilt'] as const).map((method) => {
                  const source = method === 'source';
                  const selected = source ? value === 'source' : fast;
                  return (
                    <label
                      key={method}
                      className={cn(
                        'flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-3 text-sm transition-colors hover:border-primary/60 focus-within:ring-2 focus-within:ring-ring/40',
                        selected && 'border-primary bg-primary/5',
                      )}
                    >
                      <input
                        type="radio"
                        className="mt-1 accent-primary"
                        name={inputId}
                        checked={selected}
                        value={method}
                        onChange={() => onChange(field.key, method)}
                      />
                      <span>
                        <span className="block font-medium">
                          {t(source ? 'apps.deploy.source' : 'apps.deploy.prebuilt')}
                        </span>
                        <span className="mt-1 block text-muted-foreground">
                          {t(source ? 'apps.compileHelp' : 'apps.quickHelp')}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {fast && options.includes('auto') && (
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={value === 'auto'}
                    onChange={(e) => onChange(field.key, e.target.checked ? 'auto' : 'prebuilt')}
                  />
                  {t('apps.trySource')}
                </label>
              )}
              {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
            </fieldset>
          );
        }
        if (
          field.key === 'profile' &&
          options.includes('standard') &&
          options.includes('extended')
        ) {
          if (values.build === 'prebuilt') return null;
          return (
            <div key={field.key} className="space-y-1">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  disabled={disabled}
                  checked={value === 'extended'}
                  onChange={(e) => onChange(field.key, e.target.checked ? 'extended' : 'standard')}
                />
                {t('apps.addSupport')}
              </label>
              {hint && <p className="pl-6 text-sm text-muted-foreground">{hint}</p>}
            </div>
          );
        }

        return (
          <div key={field.key} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={inputId} className="text-sm font-medium text-foreground">
                {field.required && (
                  <span className="mr-1 text-destructive" aria-hidden="true">
                    *
                  </span>
                )}
                {label}
              </Label>
              {isPassword && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onChange(field.key, generateStrongPassword(16));
                    setRevealed((prev) => ({ ...prev, [field.key]: true }));
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 text-sm font-medium text-primary hover:underline disabled:pointer-events-none disabled:opacity-50"
                >
                  <Sparkles className="size-3.5" />
                  {t('apps.generatePassword')}
                </button>
              )}
            </div>

            {showChoices ? (
              <div role="group" aria-label={label} className="flex flex-wrap gap-2">
                {options.map((opt, i) => (
                  <label
                    key={opt}
                    className={cn(
                      'inline-flex flex-auto cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-ring/40',
                      value === opt && 'border-primary bg-primary/5',
                    )}
                  >
                    <input
                      type={options.length === 1 ? 'checkbox' : 'radio'}
                      id={i === 0 ? inputId : undefined}
                      name={inputId}
                      value={opt}
                      checked={value === opt}
                      disabled={disabled}
                      onChange={(e) => onChange(field.key, e.target.checked ? opt : '')}
                      className="accent-primary"
                    />
                    {field.display?.[opt] ? pickLocalized(field.display[opt], locale, opt) : opt}
                  </label>
                ))}
              </div>
            ) : field.type === 'multiple' && options.length > 0 ? (
              <div
                role="group"
                aria-label={label}
                className="grid grid-cols-2 gap-2 sm:grid-cols-3"
              >
                {options.map((opt, index) => {
                  const selected = value.split(',').filter(Boolean);
                  return (
                    <label key={opt} className="flex items-center gap-2 text-sm">
                      <input
                        id={index === 0 ? inputId : undefined}
                        type="checkbox"
                        className="size-4 accent-primary"
                        disabled={disabled}
                        checked={selected.includes(opt)}
                        onChange={(event) => {
                          const next = event.target.checked
                            ? [...selected, opt]
                            : selected.filter((item) => item !== opt);
                          onChange(field.key, next.join(','));
                        }}
                      />
                      {field.display?.[opt] ? pickLocalized(field.display[opt], locale, opt) : opt}
                    </label>
                  );
                })}
              </div>
            ) : useSelect ? (
              <NativeSelect
                id={inputId}
                value={value}
                required={field.required}
                disabled={disabled}
                onChange={(e) => onChange(field.key, e.target.value)}
              >
                {(!field.required || !value) && (
                  <NativeSelectOption value="" disabled={field.required}>
                    —
                  </NativeSelectOption>
                )}
                {value !== '' && !options.includes(value) && (
                  <NativeSelectOption value={value}>{value}</NativeSelectOption>
                )}
                {options.map((opt) => (
                  <NativeSelectOption key={opt} value={opt}>
                    {field.display?.[opt] ? pickLocalized(field.display[opt], locale, opt) : opt}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : isPassword ? (
              <div className="flex items-stretch">
                <Input
                  id={inputId}
                  type={showPwd ? 'text' : 'password'}
                  value={value}
                  required={field.required}
                  disabled={disabled}
                  autoComplete="new-password"
                  className="rounded-r-none font-mono"
                  onChange={(e) => onChange(field.key, e.target.value)}
                />
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setRevealed((prev) => ({ ...prev, [field.key]: !showPwd }))}
                  className="inline-flex w-11 shrink-0 cursor-pointer items-center justify-center rounded-r-[7px] border border-l-0 border-input bg-muted/60 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                  aria-label={showPwd ? 'Hide password' : 'Show password'}
                >
                  {showPwd ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            ) : (
              <Input
                id={inputId}
                type="text"
                list={tagInput ? inputId + '-tags' : undefined}
                value={value}
                required={field.required}
                disabled={disabled}
                autoComplete="off"
                className={cn(field.key === 'port' && 'font-mono tabular-nums')}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            )}

            {tagInput && (
              <datalist id={inputId + '-tags'}>
                {app.versions.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            )}
            {hint && (
              <p className="text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                {hint}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface ContainerAdvancedSectionProps {
  appId: string;
  config: ContainerAdvancedConfig;
  onChange: (next: ContainerAdvancedConfig) => void;
  composeYaml: string;
  onComposeChange: (yaml: string) => void;
  rawComposeTemplate?: string;
  onShowDiff?: () => void;
  hostLimits: HostLimits | null;
  showPullImage?: boolean;
  disabled?: boolean;
}

export function ContainerAdvancedSection({
  appId,
  config,
  onChange,
  composeYaml,
  onComposeChange,
  rawComposeTemplate,
  onShowDiff,
  hostLimits,
  showPullImage = true,
  disabled = false,
}: ContainerAdvancedSectionProps) {
  const { t } = useI18n();
  const idPrefix = useId();

  const maxCpu = hostLimits?.cpu_cores ?? 4;
  const maxMemMb = hostLimits?.memory_mb ?? 4096;
  const maxMemDisplay =
    config.memory_unit === 'G' ? Number((maxMemMb / 1024).toFixed(2)) : Number(maxMemMb.toFixed(2));

  function patch(partial: Partial<ContainerAdvancedConfig>) {
    onChange({ ...config, ...partial });
  }

  return (
    <div className="space-y-4 border-t border-border pt-4">
      <div className="grid min-w-0 gap-4 sm:grid-cols-2 [&>div]:min-w-0 [&>div:last-child]:col-span-full">
        {/* Container Name */}
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-cname`} className="text-sm font-medium text-foreground">
            {t('apps.containerName')}
          </Label>
          <Input
            id={`${idPrefix}-cname`}
            value={config.container_name}
            disabled={disabled}
            placeholder={t('apps.containerNamePlaceholder', { id: appId })}
            onChange={(e) => patch({ container_name: e.target.value })}
          />
        </div>

        {/* External Port Access */}
        <div className="space-y-1.5">
          <label className="inline-flex cursor-pointer items-center gap-2 select-none">
            <input
              type="checkbox"
              checked={config.allow_port}
              disabled={disabled}
              onChange={(e) =>
                patch({
                  allow_port: e.target.checked,
                  specify_ip: e.target.checked ? config.specify_ip : '',
                })
              }
              className="size-4 rounded border-border accent-primary"
            />
            <span className="text-sm font-medium text-foreground">{t('apps.allowPort')}</span>
          </label>
          <p className="text-sm leading-relaxed text-muted-foreground">{t('apps.allowPortHint')}</p>
        </div>

        {/* Optional Specific Listen IP when External Port Access is checked */}
        {config.allow_port && (
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-specip`} className="text-sm font-medium text-foreground">
              {t('apps.specifyIP')}
            </Label>
            <Input
              id={`${idPrefix}-specip`}
              value={config.specify_ip}
              disabled={disabled}
              placeholder={t('apps.specifyIPPlaceholder')}
              className="font-mono"
              onChange={(e) => patch({ specify_ip: e.target.value })}
            />
          </div>
        )}

        {/* Restart Policy */}
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-restart`} className="text-sm font-medium text-foreground">
            <span className="mr-1 text-destructive" aria-hidden="true">
              *
            </span>
            {t('apps.restartPolicy')}
          </Label>
          <div className="max-w-[280px]">
            <NativeSelect
              id={`${idPrefix}-restart`}
              value={config.restart_policy}
              disabled={disabled}
              onChange={(e) =>
                patch({
                  restart_policy: e.target.value as ContainerAdvancedConfig['restart_policy'],
                })
              }
            >
              <NativeSelectOption value="always">{t('apps.restart.always')}</NativeSelectOption>
              <NativeSelectOption value="unless-stopped">
                {t('apps.restart.unlessStopped')}
              </NativeSelectOption>
              <NativeSelectOption value="on-failure">
                {t('apps.restart.onFailure')}
              </NativeSelectOption>
              <NativeSelectOption value="no">{t('apps.restart.no')}</NativeSelectOption>
            </NativeSelect>
          </div>
        </div>

        {/* CPU Limit */}
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-cpu`} className="text-sm font-medium text-foreground">
            <span className="mr-1 text-destructive" aria-hidden="true">
              *
            </span>
            {t('apps.cpuQuota')}
          </Label>
          <div className="flex max-w-[280px] items-stretch">
            <Input
              id={`${idPrefix}-cpu`}
              type="number"
              min={0}
              max={maxCpu}
              step="0.5"
              disabled={disabled}
              value={config.cpu_quota}
              onChange={(e) => patch({ cpu_quota: Math.max(0, Number(e.target.value) || 0) })}
              className="rounded-r-none font-mono tabular-nums"
            />
            <span className="inline-flex shrink-0 items-center rounded-r-[7px] border border-l-0 border-input bg-muted px-3.5 text-sm text-muted-foreground">
              {t('apps.cpuUnit')}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">{t('apps.cpuLimitHint', { max: maxCpu })}</p>
        </div>

        {/* Memory Limit */}
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-mem`} className="text-sm font-medium text-foreground">
            <span className="mr-1 text-destructive" aria-hidden="true">
              *
            </span>
            {t('apps.memoryLimit')}
          </Label>
          <div className="flex max-w-[280px] items-stretch">
            <Input
              id={`${idPrefix}-mem`}
              type="number"
              min={0}
              max={maxMemDisplay}
              step="1"
              disabled={disabled}
              value={config.memory_limit}
              onChange={(e) => patch({ memory_limit: Math.max(0, Number(e.target.value) || 0) })}
              className="rounded-r-none font-mono tabular-nums"
            />
            <NativeSelect
              aria-label="Memory unit"
              value={config.memory_unit}
              disabled={disabled}
              onChange={(e) => patch({ memory_unit: e.target.value === 'G' ? 'G' : 'M' })}
              wrapperClassName="w-[90px] shrink-0"
              className="rounded-l-none border-l-0 bg-muted"
            >
              <NativeSelectOption value="M">MB</NativeSelectOption>
              <NativeSelectOption value="G">GB</NativeSelectOption>
            </NativeSelect>
          </div>
          <p className="text-sm text-muted-foreground">
            {t('apps.memoryLimitHint', {
              max: maxMemDisplay,
              unit: config.memory_unit === 'G' ? 'GB' : 'MB',
            })}
          </p>
        </div>

        {/* Pull Image */}
        {showPullImage && (
          <div className="space-y-1">
            <label className="inline-flex cursor-pointer items-center gap-2 select-none">
              <input
                type="checkbox"
                checked={config.pull_image}
                disabled={disabled}
                onChange={(e) => patch({ pull_image: e.target.checked })}
                className="size-4 rounded border-border accent-primary"
              />
              <span className="text-sm font-medium text-foreground">{t('apps.pullImage')}</span>
            </label>
            <p className="text-sm text-muted-foreground">{t('apps.pullImageHint')}</p>
          </div>
        )}

        {/* Edit Compose YAML */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 select-none">
              <input
                type="checkbox"
                checked={config.edit_compose}
                disabled={disabled}
                onChange={(e) => patch({ edit_compose: e.target.checked })}
                className="size-4 rounded border-border accent-primary"
              />
              <span className="text-sm font-medium text-foreground">{t('apps.editCompose')}</span>
            </label>
            {config.edit_compose && (onShowDiff || rawComposeTemplate) && (
              <div className="flex items-center gap-1">
                {onShowDiff && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    onClick={onShowDiff}
                  >
                    <GitCompareArrows className="size-3.5" />
                    {t('apps.showDiff')}
                  </Button>
                )}
                {rawComposeTemplate && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    onClick={() => onComposeChange(rawComposeTemplate)}
                  >
                    <RotateCcw weight="regular" className="size-3.5" />
                    {t('apps.resetCompose')}
                  </Button>
                )}
              </div>
            )}
          </div>
          <p className="text-sm text-muted-foreground">{t('apps.editComposeHint')}</p>
          {config.edit_compose && (
            <Textarea
              value={composeYaml}
              disabled={disabled}
              rows={13}
              spellCheck={false}
              onChange={(e) => onComposeChange(e.target.value)}
              className="font-mono text-sm leading-relaxed"
            />
          )}
        </div>
      </div>
    </div>
  );
}
