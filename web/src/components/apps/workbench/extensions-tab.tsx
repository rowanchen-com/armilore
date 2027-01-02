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
import { categoryLabel, validPiePackage } from '@/lib/apps/extensions';
import { pickLocalized } from '@/lib/apps/fields';
import type { ExtensionCatalog, ExtensionInventory, RuntimeExtension } from '@/lib/apps/types';
import type { CapabilityAction } from '../use-instance-action';
import { CapabilityPanel } from './capability-panel';

const filters = [
  ['all', 'common.all'],
  ['installed', 'apps.installed'],
  ['available', 'apps.extensions.notInstalled'],
  ['core', 'apps.extensions.core'],
] as const;

export function ExtensionsTab({
  installId,
  catalog,
  busy,
  onApply,
}: {
  installId: number;
  catalog?: ExtensionCatalog;
  busy: boolean;
  onApply: (change: CapabilityAction) => void;
}) {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [pie, setPie] = useState('');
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
    >
      {({ core, extensions }) => {
        const isCore = (item: RuntimeExtension) => item.kind === 'core' || core.includes(item.name);
        const shown = extensions.filter(
          (item) =>
            (filter !== 'core' || isCore(item)) &&
            (filter !== 'installed' || item.installed) &&
            (filter !== 'available' || !item.installed) &&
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
        const blocked = known && (known.installed || !known.supported || isCore(known));
        return (
          <>
            <form
              className="space-y-2 rounded-lg border bg-muted/25 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (validPackage && !blocked) void apply(packageName, false);
              }}
            >
              <Label htmlFor="custom-pie">{t('apps.extensions.custom')}</Label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="custom-pie"
                  placeholder="vendor/package"
                  className="min-w-0 flex-1 basis-52 font-mono"
                  value={pie}
                  maxLength={128}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setPie(event.target.value)}
                />
                <Button type="submit" disabled={!validPackage || blocked}>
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
                aria-label={t('common.status')}
                wrapperClassName="w-44 max-w-full"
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
                    <TableHead>{t('apps.modules.mode')}</TableHead>
                    <TableHead>{t('common.status')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((item) => {
                    const locked = isCore(item);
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
                        <TableCell>
                          {locked
                            ? t('apps.extensions.core')
                            : item.kind === 'pie'
                              ? 'PIE'
                              : t('apps.extensions.prebuilt')}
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
                              {t(locked ? 'apps.extensions.core' : 'apps.extensions.locked')}
                            </span>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={remove ? !item.removable : !item.supported}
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
