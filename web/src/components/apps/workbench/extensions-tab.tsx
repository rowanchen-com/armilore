import { useState } from 'react';
import { LockSimple } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableCell,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import {
  categoryLabel,
  extensionSelection,
  findExtension,
  extensionOrigin,
  loadedExtensions,
  validExtensionSelection,
  validPiePackage,
} from '@/lib/apps/extensions';
import { pickLocalized } from '@/lib/apps/fields';
import type { ExtensionCatalog, ExtensionInventory, RuntimeExtension } from '@/lib/apps/types';
import { ExtensionBadge } from '../extension-badges';
import { ExtensionSelector } from '../extension-selector';
import { useExtensionPresets } from '../use-extension-presets';
import type { CapabilityAction } from '../use-instance-action';
import { CapabilityPanel } from './capability-panel';

const filters = [
  ['all', 'common.all'],
  ['installed', 'apps.installed'],
  ['available', 'apps.extensions.notInstalled'],
  ['builtin', 'apps.extensions.builtin'],
  ['core', 'apps.extensions.core'],
  ['official', 'apps.extensions.official'],
  ['third_party', 'apps.extensions.thirdParty'],
] as const;

function LoadedExtensions({ inventory }: { inventory: ExtensionInventory }) {
  const { t } = useI18n();
  const { count, groups } = loadedExtensions(inventory);
  return (
    <section className="space-y-3 rounded-lg border p-3">
      <h4 className="flex items-center gap-2 text-sm font-medium">
        {t('apps.extensions.loaded')}
        <Badge variant="secondary" className="tabular-nums">
          {count}
        </Badge>
      </h4>
      {!inventory.loaded && (
        <p className="text-xs text-muted-foreground">{t('apps.extensions.partial')}</p>
      )}
      <dl className="space-y-2.5">
        {groups.map(([origin, names]) => (
          <div key={origin} className="grid gap-1.5 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <dt>
              <ExtensionBadge origin={origin} />
            </dt>
            <dd className="flex flex-wrap gap-1">
              {names.map((name) => (
                <ExtensionBadge key={name} origin={origin} name={name} />
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t('apps.extensions.overviewHint')}
      </p>
    </section>
  );
}

function matchesFilter(item: RuntimeExtension, filter: string) {
  if (filter === 'all') return true;
  if (filter === 'installed') return item.installed;
  if (filter === 'available') return !item.installed;
  const origin = extensionOrigin(item);
  return origin === filter || (filter === 'third_party' && origin === 'pie');
}

// Resolve aliases against the installed image. A saved preset may have been
// created on a different PHP series or before the available modules changed.
function presetChanges(names: string[], inventory: ExtensionInventory) {
  const missing = new Set<string>();
  const skipped: string[] = [];
  for (const name of names) {
    const item = inventory.extensions.find((entry) => entry.name === name || entry.pie === name);
    if (item?.installed) continue;
    if (!item && validPiePackage(name)) missing.add(name);
    else if (item?.kind === 'prebuilt' && item.supported && !lockedExtension(item, inventory.core))
      missing.add(item.name);
    else skipped.push(name);
  }
  return { missing: [...missing], skipped };
}

function lockedExtension(item: RuntimeExtension, core: string[]) {
  return (
    item.kind === 'core' ||
    item.origin === 'builtin' ||
    item.origin === 'core' ||
    core.includes(item.name)
  );
}

export function ExtensionsTab({
  installId,
  canApplyPreset,
  version,
  catalog,
  busy,
  draft,
  onChange,
  onApply,
}: {
  installId: number;
  canApplyPreset: boolean;
  version: string;
  catalog?: ExtensionCatalog;
  draft?: string[];
  onChange: (selection?: string[]) => void;
  busy: boolean;
  onApply: (change: CapabilityAction) => void;
}) {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [pie, setPie] = useState('');
  const [presetId, setPresetId] = useState('');
  const [manualOpen, setManualOpen] = useState(!!draft);
  const custom = useExtensionPresets(canApplyPreset);
  const packageName = pie.trim();

  async function apply(extension: string, remove: boolean) {
    if (busy) return;
    if (
      remove &&
      !(await confirm({
        title: t('apps.confirmTitle', { action: t('apps.uninstall'), app: extension }),
        description: t('apps.confirmDestructive'),
        confirmText: t('apps.uninstall'),
        destructive: true,
      }))
    )
      return;
    onApply({ action: remove ? 'extension-uninstall' : 'extension-install', extension });
  }

  function description(item: RuntimeExtension) {
    const entry = catalog?.optional.find((option) => option.name === item.name);
    return pickLocalized(entry?.description, locale, '');
  }

  return (
    <CapabilityPanel<ExtensionInventory>
      title={t('apps.tab.extensions')}
      path={`/apps/installed/${installId}/extensions`}
      busy={busy}
      dirty={!!draft}
    >
      {(inventory) => {
        const { core, extensions } = inventory;
        const presets = [
          ...(inventory.presets ?? []).map((p) => ({
            ...p,
            label: pickLocalized(p.label, locale, p.id),
            custom: false,
          })),
          ...(custom.review ?? []).map((p) => ({
            id: 'user:' + p.id,
            label: t('apps.selection.user', { name: p.name }),
            extensions: p.extensions,
            custom: true,
          })),
        ];
        const preset = presets.find((p) => p.id === presetId) ?? presets[0];
        const { missing, skipped } = presetChanges(preset?.extensions ?? [], inventory);
        const isLocked = (item: RuntimeExtension) => lockedExtension(item, core);
        const shown = extensions.filter(
          (item) =>
            matchesFilter(item, filter) &&
            [
              item.name,
              item.module,
              item.pie,
              item.category,
              categoryLabel(item.category, t),
              description(item),
            ]
              .join(' ')
              .toLowerCase()
              .includes(query.trim().toLowerCase()),
        );
        const known = extensions.find((item) => item.pie === packageName);
        const validPackage = validPiePackage(packageName);
        const blocked = known && (known.installed || !known.supported || isLocked(known));
        const token = (item: RuntimeExtension) =>
          item.kind === 'pie' && item.pie ? item.pie : item.name;
        const editable = extensions.filter((item) => !isLocked(item) && item.removable);
        const current = editable.map(token);
        const selected =
          catalog && draft ? extensionSelection(draft, catalog, version).selected : current;
        const desired = new Set(
          selected.map((name) => (catalog ? (findExtension(catalog, name)?.name ?? name) : name)),
        );
        const install = [...desired].filter(
          (name) =>
            !extensions.some(
              (item) =>
                (item.name === name || item.pie === name) &&
                (item.installed || item.removable || !item.supported || isLocked(item)),
            ),
        );
        const remove = editable
          .filter((item) => !desired.has(item.name) && !desired.has(token(item)))
          .map(token);
        async function applySelection() {
          if (busy || !draft || (!install.length && !remove.length)) return;
          const description = [
            install.length ? t('apps.install') + ' · ' + install.join(', ') : '',
            remove.length ? t('apps.uninstall') + ' · ' + remove.join(', ') : '',
            t('apps.selection.sequence'),
          ]
            .filter(Boolean)
            .join('\n');
          if (
            await confirm({
              title: t('apps.tab.extensions'),
              description,
              confirmText: t('common.confirm'),
              destructive: !!remove.length,
            })
          ) {
            onApply({ action: 'extensions-apply', install, remove });
          }
        }
        return (
          <>
            <LoadedExtensions inventory={inventory} />
            {custom.error && (
              <p
                role="alert"
                className="flex items-center justify-between gap-2 text-sm text-destructive"
              >
                {custom.error}
                <Button variant="outline" size="sm" onClick={custom.refresh}>
                  {t('common.refresh')}
                </Button>
              </p>
            )}
            {canApplyPreset && preset && (
              <section className="space-y-2 rounded-lg border p-3">
                <Label htmlFor="runtime-preset">{t('apps.selection.preset')}</Label>
                <div className="flex flex-wrap gap-2">
                  <NativeSelect
                    id="runtime-preset"
                    wrapperClassName="flex-1 basis-52"
                    value={preset.id}
                    disabled={busy || !!draft}
                    onChange={(event) => setPresetId(event.target.value)}
                  >
                    {presets.map((p) => (
                      <NativeSelectOption key={p.id} value={p.id}>
                        {p.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button
                    disabled={busy || !!draft || !missing.length}
                    onClick={() =>
                      onApply(
                        preset.custom
                          ? { action: 'extensions-apply', install: missing, remove: [] }
                          : { action: 'extensions-apply', preset: preset.id },
                      )
                    }
                  >
                    {t('apps.fpm.applyPreset')}
                  </Button>
                </div>
                <p className="text-sm wrap-anywhere text-muted-foreground" role="status">
                  {missing.length
                    ? t('apps.fpm.presetHint', { names: missing.join(', ') })
                    : !skipped.length && t('apps.installed')}
                </p>
                {skipped.length > 0 && (
                  <p className="text-sm wrap-anywhere text-warning">
                    {t('apps.extensions.skipped', { version, names: skipped.join(', ') })}
                  </p>
                )}
                {preset.custom && missing.length > 1 && (
                  <p className="text-xs text-muted-foreground">{t('apps.selection.sequence')}</p>
                )}
                {missing.some(validPiePackage) && (
                  <p className="text-sm text-warning">{t('apps.extensions.rebuild')}</p>
                )}
              </section>
            )}
            {catalog && (
              <details
                className="space-y-3 rounded-lg border p-3"
                open={manualOpen}
                onToggle={(event) => setManualOpen(event.currentTarget.open)}
              >
                <summary className="cursor-pointer text-sm font-medium">
                  {t('apps.selection.manual')}
                  {draft && ' •'}
                </summary>
                {manualOpen && (
                  <ExtensionSelector
                    catalog={catalog}
                    version={version}
                    value={draft ?? current}
                    onChange={onChange}
                    disabled={busy}
                  />
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="outline"
                    disabled={busy || !draft}
                    onClick={() => onChange(undefined)}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      !draft ||
                      (!install.length && !remove.length) ||
                      !validExtensionSelection(selected, catalog)
                    }
                    onClick={() => void applySelection()}
                  >
                    {t('common.save')}
                  </Button>
                </div>
              </details>
            )}
            <form
              className="space-y-2 rounded-lg border bg-muted/25 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (!draft && validPackage && !blocked) void apply(packageName, false);
              }}
            >
              <Label htmlFor="custom-pie">{t('apps.extensions.custom')}</Label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="custom-pie"
                  placeholder="vendor/package"
                  className="min-w-0 flex-1 basis-52 font-mono"
                  value={pie}
                  disabled={busy || !!draft}
                  maxLength={128}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setPie(event.target.value)}
                />
                <Button type="submit" disabled={busy || !!draft || !validPackage || blocked}>
                  {t('apps.install')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t('apps.extensions.rebuild')}</p>
              {packageName && (!validPackage || blocked) && (
                <p className="text-xs text-destructive" role="alert">
                  {t(
                    !validPackage
                      ? 'apps.extensions.invalid'
                      : known?.installed
                        ? 'apps.installed'
                        : 'apps.extensions.unsupported',
                  )}
                </p>
              )}
            </form>
            <div className="flex flex-wrap gap-2">
              <Input
                type="search"
                className="min-w-0 flex-1 basis-44"
                aria-label={t('apps.selection.search')}
                placeholder={t('apps.selection.search')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <NativeSelect
                aria-label={t('common.status') + ' / ' + t('apps.extensions.origin')}
                wrapperClassName="w-60 max-w-full"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              >
                {filters.map(([id, label]) => (
                  <NativeSelectOption key={id} value={id}>
                    {t(label)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('common.name')}</TableHead>
                    <TableHead>{t('apps.extensions.origin')}</TableHead>
                    <TableHead>{t('common.status')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((item) => {
                    const locked = isLocked(item);
                    const remove = item.installed || item.removable;
                    const extension = item.kind === 'pie' && item.pie ? item.pie : item.name;
                    return (
                      <TableRow key={item.name}>
                        <TableCell className="min-w-48 wrap-anywhere">
                          <code>{item.name}</code>
                          {item.pie && (
                            <code className="ml-2 text-xs text-muted-foreground">{item.pie}</code>
                          )}
                          <p className="text-xs text-muted-foreground">{description(item)}</p>
                        </TableCell>
                        <TableCell className="min-w-32">
                          <ExtensionBadge origin={extensionOrigin(item)} />
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              item.installed ? 'success' : item.supported ? 'secondary' : 'warning'
                            }
                          >
                            {t(
                              item.installed
                                ? 'apps.installed'
                                : item.supported
                                  ? 'apps.extensions.notInstalled'
                                  : 'apps.extensions.unsupported',
                            )}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          {locked || (item.installed && !item.removable) ? (
                            <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
                              <LockSimple className="size-4" aria-hidden="true" />
                              {t(locked ? 'apps.extensions.protected' : 'apps.extensions.locked')}
                            </span>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                busy || !!draft || (remove ? !item.removable : !item.supported)
                              }
                              onClick={() => void apply(extension, remove)}
                            >
                              {t(remove ? 'apps.uninstall' : 'apps.install')}
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {!shown.length && (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center text-muted-foreground">
                        {t('common.noResults')}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        );
      }}
    </CapabilityPanel>
  );
}
