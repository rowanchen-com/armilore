import { useId, useState } from 'react';
import { Eye, EyeSlash as EyeOff, Sparkle as Sparkles, X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import {
  actionFieldOptions,
  generateStrongPassword,
  manualExtension,
  pickLocalized,
  releaseField,
} from '@/lib/apps/fields';
import { type AppActionField, type AppPackage } from '@/lib/apps/types';
import { cn } from '@/lib/utils';
import { SelectionTemplates } from './selection-templates';

interface ManifestFieldsProps {
  app: AppPackage;
  fields: AppActionField[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  disabled?: boolean;
  /** Optional list of field keys to omit (e.g. when represented by another control). */
  hiddenKeys?: readonly string[];
  installedVersions?: ReadonlySet<string>;
}

/** Fixed options are a whitelist. For an open list the display map supplies shortcuts. */
function MultiChoiceField({
  app,
  field,
  version,
  label,
  options,
  hint,
  value,
  disabled,
  onChange,
}: {
  app: AppPackage;
  field: AppActionField;
  version: string;
  label: string;
  options: string[];
  hint: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { locale, t } = useI18n();
  const custom = !options.length;
  const name = (key: string) => pickLocalized(field.display?.[key], locale, key);
  const catalog = custom
    ? Object.keys(field.display ?? {}).sort((a, b) => name(a).localeCompare(name(b), locale))
    : options;
  const manual = catalog.filter((key) => manualExtension(field.manual_on?.[key], version));
  const choices = manual.length ? catalog.filter((key) => !manual.includes(key)) : catalog;
  const selected = value.split(',').filter(Boolean);
  // A pinned package (vendor/name:version) still belongs to its quick choice.
  const keyFor = (item: string) => (custom ? item.split(':')[0] : item);
  const explicit = custom ? selected.filter((item) => !catalog.includes(item)) : [];
  return (
    <fieldset disabled={disabled} className="col-span-full min-w-0 space-y-2">
      <legend className="flex w-full flex-wrap items-center gap-2 text-sm font-medium">
        {field.required && (
          <span className="text-destructive" aria-hidden="true">
            *
          </span>
        )}
        {label}
        {(options.length > 0 || field.suggest === 'workbench/extensions') && (
          <SelectionTemplates
            packageId={app.id}
            fieldKey={field.key}
            label={label}
            value={value}
            disabled={disabled}
            optionName={(item) => {
              const key = keyFor(item);
              return custom && item !== key ? item : name(key);
            }}
            canApply={(items) => custom || items.every((item) => options.includes(item))}
            onApply={(items) => onChange(items.join(','))}
          />
        )}
        {!!selected.length && (
          <span className="text-muted-foreground tabular-nums">
            {t('apps.selectionCount', { count: selected.length })}
          </span>
        )}
        {!field.required && !!selected.length && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange('')}
            className="ml-auto cursor-pointer text-sm font-normal text-muted-foreground hover:text-foreground hover:underline"
          >
            {t('apps.clearSelection')}
          </button>
        )}
      </legend>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {[...choices, ...manual].map((key) => {
          const checked = selected.some((item) => keyFor(item) === key);
          return (
            <label
              key={key}
              title={key}
              className={cn(
                'flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-sm transition-colors hover:border-primary/60 focus-within:ring-2 focus-within:ring-ring/40',
                checked && 'border-primary/60 bg-primary/5',
                manual.includes(key) && 'col-span-full border-dashed',
              )}
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                checked={checked}
                onChange={() =>
                  onChange(
                    (checked
                      ? selected.filter((item) => keyFor(item) !== key)
                      : [...selected, key]
                    ).join(','),
                  )
                }
              />
              <span className="[overflow-wrap:anywhere]">{name(key)}</span>
              {manual.includes(key) && (
                <span className="text-xs text-warning">
                  {t('apps.checkExtension', { version })}
                </span>
              )}
            </label>
          );
        })}
      </div>
      {explicit.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {explicit.map((item, index) => (
            <li
              key={item + ':' + index}
              className="flex max-w-full items-center gap-1 rounded-md bg-muted pl-2"
            >
              <code className="text-xs [overflow-wrap:anywhere]">{item}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('common.delete') + ' ' + item}
                onClick={() => onChange(selected.filter((value) => value !== item).join(','))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      {custom && (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer font-medium">{t('apps.editPackages')}</summary>
          <Textarea
            aria-label={t('apps.editPackages')}
            rows={2}
            spellCheck={false}
            className="mt-2 font-mono text-sm"
            value={value}
            onChange={(event) => onChange(event.target.value.replace(/\s+/g, ''))}
          />
          <p className="mt-1 text-muted-foreground">{t('apps.packageHelp')}</p>
        </details>
      )}
    </fieldset>
  );
}

export function ManifestFields(props: ManifestFieldsProps) {
  const { t, locale } = useI18n();
  const extra = props.fields.filter((f) => f.advanced && !props.hiddenKeys?.includes(f.key));
  if (!extra.length) return <FieldGrid {...props} />;
  return (
    <div className="space-y-4">
      <FieldGrid {...props} fields={props.fields.filter((f) => !f.advanced)} />
      <details className="group min-w-0 border-t pt-3 text-sm">
        <summary className="cursor-pointer font-medium">
          {t('apps.advanced')}
          <span className="ml-2 font-normal text-muted-foreground group-open:hidden">
            {extra.map((f) => pickLocalized(f.label, locale, f.key)).join(' · ')}
          </span>
        </summary>
        <div className="pt-3">
          <FieldGrid {...props} fields={extra} />
        </div>
      </details>
    </div>
  );
}

function FieldGrid({
  app,
  fields,
  values,
  onChange,
  disabled = false,
  hiddenKeys = [],
  installedVersions,
}: ManifestFieldsProps) {
  const { locale, t } = useI18n();
  const idPrefix = useId();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  const visibleFields = fields.filter(
    (f) =>
      !hiddenKeys.includes(f.key) &&
      !(f.key === 'profile' && (values.build === 'prebuilt' || values.build === 'auto')),
  );
  if (visibleFields.length === 0) return null;

  return (
    <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2">
      {visibleFields.map((field) => {
        const inputId = `${idPrefix}-${field.key}`;
        const label = pickLocalized(field.label, locale, field.key);
        const hint = field.hint ? pickLocalized(field.hint, locale, '') : '';
        const value = values[field.key] ?? '';
        const options = actionFieldOptions(app, field);
        const useSelect = field.type === 'select' && options.length > 0;
        const isPassword = field.type === 'password';
        const tagInput = field.key === 'tag' && field.type === 'text' && app.versions.length > 0;
        const versions = releaseField(field);
        const tagButtons = tagInput && app.versions.length > 1 && app.versions.length <= 8;
        const recommended = installedVersions && (versions || tagInput) ? app.version : undefined;
        const showChoices =
          useSelect &&
          field.required &&
          (versions ? options.length <= 8 : options.length <= 3) &&
          !['tag', 'build', 'profile'].includes(field.key);
        const showPwd = Boolean(revealed[field.key]);
        if (field.key === 'build' && options.length === 1) {
          const method = options[0];
          return (
            <div key={field.key} className="col-span-full min-w-0 space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <span className="font-medium">
                  {pickLocalized(field.display?.[method], locale, method)}
                </span>
              </div>
              {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
            </div>
          );
        }
        if (field.key === 'build' && options.includes('source') && options.includes('prebuilt')) {
          const fast = value === 'prebuilt' || value === 'auto';
          return (
            <fieldset
              key={field.key}
              disabled={disabled}
              className="col-span-full min-w-0 space-y-2"
            >
              <legend className="text-sm font-medium">{label}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(['source', 'prebuilt'] as const).map((method) => {
                  const source = method === 'source';
                  const selected = source ? value === 'source' : fast;
                  return (
                    <label
                      key={method}
                      className={cn(
                        'flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors hover:border-primary/60 focus-within:ring-2 focus-within:ring-ring/40',
                        selected && 'border-primary bg-primary/5',
                      )}
                    >
                      <input
                        type="radio"
                        className="accent-primary"
                        name={inputId}
                        checked={selected}
                        value={method}
                        onChange={() => onChange(field.key, method)}
                      />
                      <span className="font-medium">
                        {t(source ? 'apps.deploy.source' : 'apps.deploy.prebuilt')}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="text-sm text-muted-foreground">
                {fast && fields.some((f) => f.key === 'profile')
                  ? t('apps.fixedModules')
                  : t(fast ? 'apps.quickHelp' : 'apps.compileHelp')}
                {hint && <> {hint}</>}
              </p>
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
            </fieldset>
          );
        }
        if (
          field.type === 'multiple' &&
          (options.length || Object.keys(field.display ?? {}).length)
        ) {
          return (
            <MultiChoiceField
              key={field.key}
              app={app}
              field={field}
              version={values.version || app.version}
              options={options}
              label={label}
              hint={hint}
              value={value}
              disabled={disabled}
              onChange={(next) => onChange(field.key, next)}
            />
          );
        }
        const numeric = field.type === 'text' && /^\d+$/.test(field.default ?? '');
        const compact = numeric || field.advanced || (useSelect && !versions && options.length > 3);

        return (
          <div key={field.key} className={cn('min-w-0 space-y-1.5', !compact && 'col-span-full')}>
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
                {options.map((opt, i) => {
                  const inUse = versions && installedVersions?.has(opt);
                  return (
                    <label
                      key={opt}
                      className={cn(
                        'inline-flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring/40',
                        versions ? 'font-medium tabular-nums' : 'flex-auto',
                        inUse
                          ? 'cursor-not-allowed bg-muted text-muted-foreground'
                          : 'cursor-pointer hover:border-primary/60',
                        !inUse &&
                          value === opt &&
                          (versions
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-primary bg-primary/5'),
                      )}
                    >
                      <input
                        type={!versions && options.length === 1 ? 'checkbox' : 'radio'}
                        id={i === 0 ? inputId : undefined}
                        name={inputId}
                        value={opt}
                        checked={value === opt}
                        disabled={disabled || inUse}
                        onChange={(e) => onChange(field.key, e.target.checked ? opt : '')}
                        className={versions ? 'sr-only' : 'accent-primary'}
                      />
                      {pickLocalized(field.display?.[opt], locale, opt)}
                      {inUse ? (
                        <span className="text-xs">{t('apps.installed')}</span>
                      ) : (
                        options.length > 1 &&
                        opt === recommended && (
                          <span className="text-xs">{t('apps.recommended')}</span>
                        )
                      )}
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
                  <NativeSelectOption
                    key={opt}
                    value={opt}
                    disabled={versions && installedVersions?.has(opt)}
                  >
                    {pickLocalized(field.display?.[opt], locale, opt)}
                    {versions && installedVersions?.has(opt)
                      ? ' · ' + t('apps.installed')
                      : opt === recommended && ' · ' + t('apps.recommended')}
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
                  aria-label={t('common.showPassword')}
                >
                  {showPwd ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            ) : (
              <Input
                id={inputId}
                type="text"
                inputMode={numeric ? 'numeric' : undefined}
                list={tagInput && !tagButtons ? inputId + '-tags' : undefined}
                value={value}
                required={field.required}
                disabled={disabled}
                autoComplete="off"
                className={cn(numeric && 'tabular-nums')}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            )}

            {tagButtons ? (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
                {app.versions.map((tag) => (
                  <Button
                    key={tag}
                    type="button"
                    size="sm"
                    disabled={disabled}
                    aria-pressed={tag === value}
                    variant={tag === value ? 'default' : 'outline'}
                    onClick={() => onChange(field.key, tag)}
                  >
                    {tag}
                    {tag === recommended && ' · ' + t('apps.recommended')}
                  </Button>
                ))}
              </div>
            ) : (
              tagInput && (
                <datalist id={inputId + '-tags'}>
                  {app.versions.map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
              )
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
