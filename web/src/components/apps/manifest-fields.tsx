import { useId, useState } from 'react';
import { Eye, EyeSlash as EyeOff, Sparkle as Sparkles, Warning } from '@phosphor-icons/react';
import { CollapsibleSection } from '@/components/common/form-section';
import { CredentialUsername } from '@/components/common/password-input';
import { ExtensionPresetsDialog } from '@/components/runtimes/extension-presets-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DialogPresence } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { ExtensionSelector, ModuleSelector } from './extension-selector';
import { splitSelection } from '@/lib/apps/extensions';
import {
  actionFieldOptions,
  isPortField,
  type PortNotice,
  generateStrongPassword,
  pickLocalized,
  releaseField,
} from '@/lib/apps/fields';
import type { AppActionField, AppPackage } from '@/lib/apps/types';
import { cn } from '@/lib/utils';

interface ManifestFieldsProps {
  app: AppPackage;
  accountLabel?: string;
  version?: string;
  portWarnings?: ReadonlyMap<string, PortNotice>;
  fields: AppActionField[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  disabled?: boolean;
}

export function ManifestFields(props: ManifestFieldsProps) {
  const { t, locale } = useI18n();
  const extra = props.fields.filter((f) => f.advanced);
  const account = props.fields.some((field) => field.type === 'password') && (
    <CredentialUsername value={props.values.username || props.accountLabel || props.app.name} />
  );
  if (!extra.length)
    return (
      <>
        {account}
        <FieldGrid {...props} />
      </>
    );
  return (
    <div className="space-y-4">
      {account}
      <FieldGrid {...props} fields={props.fields.filter((f) => !f.advanced)} />
      <CollapsibleSection
        title={t('apps.advanced')}
        summary={extra.map((f) => pickLocalized(f.label, locale, f.key)).join(' · ')}
      >
        <FieldGrid {...props} fields={extra} />
      </CollapsibleSection>
    </div>
  );
}

function FieldGrid({
  app,
  version,
  portWarnings,
  fields,
  values,
  onChange,
  disabled = false,
}: ManifestFieldsProps) {
  const { locale, t } = useI18n();
  const idPrefix = useId();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [refreshPresets, setRefreshPresets] = useState<() => void>();

  if (!fields.length) return null;

  return (
    <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2">
      {fields.map((field) => {
        const inputId = `${idPrefix}-${field.key}`;
        const label = pickLocalized(field.label, locale, field.key);
        const hint = field.hint ? pickLocalized(field.hint, locale, '') : '';
        const value = values[field.key] ?? '';
        if (field.type === 'multiselect') {
          const selection = {
            id: inputId,
            value: splitSelection(value),
            disabled,
            onChange: (selected: string[]) => onChange(field.key, selected.join(',')),
          };
          const catalog =
            field.key === 'extensions' && app.capabilities.includes('runtime.extensions')
              ? app.extensions
              : undefined;
          return (
            <fieldset key={field.key} className="col-span-full min-w-0 space-y-2 border-t pt-3">
              {catalog ? (
                <>
                  <Alert variant="warning">
                    <AlertDescription>{t('runtime.buildTime')}</AlertDescription>
                  </Alert>
                  <ExtensionSelector
                    {...selection}
                    catalog={catalog}
                    version={version ?? app.version}
                    onManagePresets={(refresh) => setRefreshPresets(() => refresh)}
                  />
                  <DialogPresence>
                    {refreshPresets && (
                      <ExtensionPresetsDialog
                        catalog={catalog}
                        onClose={() => {
                          refreshPresets();
                          setRefreshPresets(undefined);
                        }}
                      />
                    )}
                  </DialogPresence>
                </>
              ) : (
                <>
                  <Label htmlFor={inputId}>{label}</Label>
                  <ModuleSelector {...selection} field={field} />
                </>
              )}
              {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
            </fieldset>
          );
        }
        const options = actionFieldOptions(app, field);
        const useSelect = field.type === 'select' && options.length > 0;
        const isPassword = field.type === 'password';
        const versions = releaseField(field);
        const recommended = versions && options.length > 1 ? app.version : undefined;
        const showChoices = useSelect && field.required && options.length <= (versions ? 8 : 3);
        const showPwd = Boolean(revealed[field.key]);
        const numeric =
          field.type === 'text' && (/^\d+$/.test(field.default ?? '') || isPortField(field.key));
        const compact = numeric || field.advanced || (useSelect && !versions && options.length > 3);
        const warning = portWarnings?.get(field.key);
        const warningId = warning ? inputId + '-port-warning' : undefined;
        const invalid = warning?.kind === 'duplicate' || warning?.kind === 'range';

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
                  className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline disabled:pointer-events-none disabled:opacity-50"
                >
                  <Sparkles className="size-3.5" />
                  {t('apps.generatePassword')}
                </button>
              )}
            </div>

            {showChoices ? (
              <div
                role="group"
                aria-label={label}
                aria-invalid={invalid || undefined}
                aria-describedby={warningId}
                className="flex flex-wrap gap-2"
              >
                {options.map((opt, i) => {
                  return (
                    <label
                      key={opt}
                      className={cn(
                        'inline-flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                        versions ? 'font-medium tabular-nums' : 'flex-auto',
                        'cursor-pointer hover:border-primary/60',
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
                        disabled={disabled}
                        onChange={(e) => onChange(field.key, e.target.checked ? opt : '')}
                        className={versions ? 'sr-only' : 'accent-primary'}
                      />
                      {pickLocalized(field.display?.[opt], locale, opt)}
                      {opt === recommended && (
                        <span className="text-xs">{t('apps.recommended')}</span>
                      )}
                    </label>
                  );
                })}
              </div>
            ) : useSelect ? (
              <NativeSelect
                id={inputId}
                aria-invalid={invalid || undefined}
                aria-describedby={warningId}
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
                    {pickLocalized(field.display?.[opt], locale, opt)}
                    {opt === recommended && ' · ' + t('apps.recommended')}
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
                  onDoubleClick={(event) => event.currentTarget.select()}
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
                maxLength={field.key === 'remark' ? 255 : undefined}
                aria-invalid={invalid || undefined}
                aria-describedby={warningId}
                inputMode={numeric ? 'numeric' : undefined}
                value={value}
                required={field.required}
                disabled={disabled}
                autoComplete="off"
                className={cn(numeric && 'tabular-nums')}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            )}

            {warning?.kind === 'suggested' ? (
              <p id={warningId} role="status" className="text-xs text-muted-foreground">
                {t('apps.suggestedPort', { port: warning.original, next: value })}
              </p>
            ) : (
              warning && (
                <div
                  id={warningId}
                  role="status"
                  className={cn(
                    'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs',
                    invalid ? 'text-destructive' : 'text-warning',
                  )}
                >
                  <span className="flex items-start gap-1.5">
                    <Warning className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    {warning.kind === 'range'
                      ? t('apps.portRange')
                      : warning.kind === 'duplicate'
                        ? t('apps.portConflict')
                        : t('apps.hostPortBusy', { port: value })}
                  </span>
                  {warning.kind !== 'range' && warning.next !== undefined && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={disabled}
                      onClick={() => onChange(field.key, String(warning.next))}
                    >
                      {t('apps.usePort', { port: warning.next })}
                    </Button>
                  )}
                </div>
              )
            )}
            {hint && (
              <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                {hint}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
