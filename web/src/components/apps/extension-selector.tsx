import { useId, useState } from 'react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import {
  categoryLabel,
  extensionOrigin,
  extensionSelection,
  splitSelection,
  supportedOn,
  validExtensionSelection,
} from '@/lib/apps/extensions';
import { pickLocalized } from '@/lib/apps/fields';
import type { AppActionField, ExtensionCatalog, ExtensionOrigin } from '@/lib/apps/types';
import { cn } from '@/lib/utils';
import { ExtensionBadge, RequiredExtensions } from './extension-badges';
import { useExtensionPresets } from './use-extension-presets';

interface Choice {
  name: string;
  description: string;
  category?: string;
  pie?: string | null;
  origin?: ExtensionOrigin;
}

interface SelectionProps {
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
  id?: string;
}

interface Preset {
  id: string;
  label: string;
  values: string[];
}

export function PresetPicker({
  id,
  presets,
  value,
  disabled,
  onChange,
}: SelectionProps & {
  presets: Preset[];
}) {
  const { t } = useI18n();
  // Two presets may contain the same choices. Remember the user's explicit
  // choice, including manual mode, until the selection itself changes.
  const [picked, setPicked] = useState<{ id: string; selection: string }>();
  const signature = (values: string[]) => JSON.stringify([...values].sort());
  const selection = signature(value);
  const matches = presets.filter((p) => signature(p.values) === selection);
  const current =
    picked?.selection === selection && (!picked.id || matches.some((p) => p.id === picked.id))
      ? picked.id
      : (matches[0]?.id ?? '');
  return (
    <>
      <NativeSelect
        id={id}
        aria-label={t('apps.selection.preset')}
        value={current}
        disabled={disabled}
        onChange={(event) => {
          const preset = presets.find((p) => p.id === event.target.value);
          setPicked({
            id: event.target.value,
            selection: preset ? signature(preset.values) : selection,
          });
          if (preset) onChange([...preset.values]);
        }}
      >
        <NativeSelectOption value="">{t('apps.selection.manual')}</NativeSelectOption>
        {presets.map((preset) => (
          <NativeSelectOption key={preset.id} value={preset.id}>
            {preset.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {!current && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('apps.selection.manualHint')}
        </p>
      )}
    </>
  );
}

function ChoiceList({
  choices,
  value,
  disabled,
  onChange,
  count = value.length,
}: SelectionProps & {
  choices: Choice[];
  count?: number;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const categories = [
    ...new Set(choices.flatMap((item) => (item.category ? [item.category] : []))),
  ];
  const category = categories.includes(filter) ? filter : '';
  const shown = choices.filter(
    (item) =>
      (!category || category === item.category) &&
      [item.name, item.pie, item.description]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{t('apps.selectionCount', { count })}</span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled || !value.length}
          onClick={() => onChange([])}
        >
          {t('apps.clearSelection')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Input
          type="search"
          className="min-w-0 flex-1 basis-44"
          aria-label={t('apps.selection.search')}
          placeholder={t('apps.selection.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
        {categories.length > 0 && (
          <NativeSelect
            wrapperClassName="w-40 max-w-full"
            aria-label={t('apps.selection.category')}
            value={category}
            onChange={(event) => setFilter(event.target.value)}
          >
            <NativeSelectOption value="">{t('apps.selection.category')}</NativeSelectOption>
            {categories.map((name) => (
              <NativeSelectOption key={name} value={name}>
                {categoryLabel(name, t)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </div>
      <div className="grid max-h-72 gap-2 overflow-y-auto p-0.5 sm:grid-cols-2">
        {shown.map(({ name, pie, description, origin }) => {
          const checked = value.some((token) => token === name || token === pie);
          return (
            <label
              key={name}
              className={cn(
                'flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border p-2.5 hover:border-primary/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                checked && 'border-primary/40 bg-primary/5',
              )}
            >
              <NativeInput
                type="checkbox"
                checked={checked}
                disabled={disabled}
                className="mt-0.5 size-4 shrink-0 accent-primary"
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...value, name]
                      : value.filter((token) => token !== name && token !== pie),
                  )
                }
              />
              <span className="min-w-0 text-sm wrap-anywhere">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <code>{name}</code>
                  {origin && <ExtensionBadge origin={origin} />}
                </span>
                {description && (
                  <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
                )}
              </span>
            </label>
          );
        })}
        {!shown.length && (
          <p className="col-span-full py-3 text-center text-sm text-muted-foreground">
            {t('common.noResults')}
          </p>
        )}
      </div>
    </div>
  );
}

export function ModuleSelector({ field, ...props }: SelectionProps & { field: AppActionField }) {
  const { locale, t } = useI18n();
  const options = field.options ?? [];
  const presets = [
    {
      id: 'default',
      label: t('apps.selection.defaults'),
      values: splitSelection(field.default ?? ''),
    },
    { id: 'all', label: t('common.all'), values: options },
  ];
  return (
    <div className="space-y-2">
      <PresetPicker {...props} presets={presets} />
      <ChoiceList
        {...props}
        choices={options.map((name) => ({
          name,
          description: pickLocalized(field.display?.[name], locale, ''),
        }))}
      />
    </div>
  );
}

export function ExtensionSelector({
  catalog,
  version,
  onManagePresets,
  ...props
}: SelectionProps & {
  catalog: ExtensionCatalog;
  version?: string;
  onManagePresets?: (refresh: () => void) => void;
}) {
  const { locale, t } = useI18n();
  const id = useId();
  const { value, onChange, disabled } = props;
  const { review, error, refresh } = useExtensionPresets(!!version);
  const presets: Preset[] = [
    ...catalog.presets.map((p) => ({
      id: p.id,
      label: pickLocalized(p.label, locale, p.id),
      values: p.extensions,
    })),
    {
      id: 'catalog:all',
      label: t('common.all'),
      values: catalog.optional
        .filter((item) => supportedOn(item, version))
        .map((item) => item.name),
    },
    ...(review ?? []).map((p) => ({
      id: 'user:' + p.id,
      label: t('apps.selection.user', { name: p.name }),
      values: p.extensions,
    })),
  ];
  const choices = catalog.optional
    .filter((item) => supportedOn(item, version))
    .map((item) => ({
      ...item,
      origin: extensionOrigin(item),
      description: pickLocalized(item.description, locale, ''),
    }));
  const { selected, skipped } = extensionSelection(value, catalog, version);
  const invalid = !validExtensionSelection(selected, catalog);
  const names = new Set(catalog.optional.map((item) => item.name));
  const packages = value.filter((token) => !names.has(token)).join(', ');
  // Preserve the text and caret while typing commas and partial package names.
  // The form always has the current selection, even before the input loses focus.
  const [editing, setEditing] = useState<{ text: string; checked: string[] }>();
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor={props.id ?? id}>{t('apps.selection.preset')}</Label>
          {onManagePresets && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => onManagePresets(refresh)}
            >
              {t('runtimes.presets')}
            </Button>
          )}
        </div>
        <PresetPicker {...props} id={props.id ?? id} presets={presets} />
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 text-xs text-destructive"
          >
            {error}
            <Button type="button" variant="outline" size="xs" onClick={refresh}>
              {t('common.refresh')}
            </Button>
          </div>
        )}
      </div>
      <RequiredExtensions core={catalog.core} />
      <div className="space-y-1">
        <div className="text-sm font-medium">{t('apps.extensions.optional')}</div>
        {skipped.length > 0 && (
          <p role="status" className="text-xs wrap-anywhere text-warning">
            {t('apps.extensions.skipped', { version: version ?? '', names: skipped.join(', ') })}
          </p>
        )}
        <ChoiceList {...props} count={selected.length} choices={choices} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id + '-packages'}>{t('apps.extensions.custom')}</Label>
        <Input
          id={id + '-packages'}
          value={editing?.text ?? packages}
          placeholder={[choices[0]?.name, 'vendor/package'].filter(Boolean).join(', ')}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={invalid}
          className="font-mono"
          onChange={(event) => {
            const checked = editing?.checked ?? value.filter((token) => names.has(token));
            const text = event.target.value;
            setEditing({ checked, text });
            onChange([...checked, ...splitSelection(text)]);
          }}
          onBlur={() => setEditing(undefined)}
        />
        <p className="text-xs text-muted-foreground">
          {t(onManagePresets ? 'runtime.manualExtensions' : 'apps.extensions.hint')}
        </p>
        {invalid && (
          <p role="alert" className="text-xs text-destructive">
            {t('apps.extensions.invalid')}
          </p>
        )}
      </div>
    </div>
  );
}
