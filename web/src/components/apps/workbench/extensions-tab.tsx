import { useCallback, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { RefreshButton } from '@/components/common/refresh-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { extensionPath } from '@/lib/apps/instances';
import { manualExtension, pickLocalized } from '@/lib/apps/fields';
import type {
  AppAction,
  AppExtensionItem,
  InstalledAppInstance,
  ExtensionInventory,
} from '@/lib/apps/types';
import { SelectionTemplates } from '../selection-templates';
import { ExtensionTable } from './extension-table';

type Inventory = ExtensionInventory;
interface Props {
  instance: InstalledAppInstance;
  busy: boolean;
  isAdmin: boolean;
  onRun: (action: AppAction, params: Record<string, string>) => Promise<void>;
}

const filters = {
  all: 'apps.allModules',
  installed: 'apps.native.extInstalled',
  available: 'apps.native.extNotInstalled',
  core: 'apps.native.extCore',
  external: 'sysx.externalModule',
} as const;
type Filter = keyof typeof filters;

function matches(item: AppExtensionItem, filter: Filter) {
  switch (filter) {
    case 'installed':
      return item.installed;
    case 'available':
      return !item.installed;
    case 'core':
      return item.core;
    case 'external':
      return item.installed && !item.manageable && !item.core;
    default:
      return true;
  }
}

export function WorkbenchExtensionsTab({ instance, busy, isAdmin, onRun }: Props) {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [items, setItems] = useState<Inventory>();
  const [pending, setPending] = useState<string[]>([]);
  const [selection, select] = useState<AppExtensionItem[]>([]);
  const path = extensionPath(instance);
  const load = useCallback(
    async (read: PollFetcher) => {
      if (busy) return;
      const result = await read<Inventory>(path);
      setItems(result);
      // A refresh or a finished job may have reversed the available action.
      // Never turn a selected install into an uninstall.
      select((current) =>
        current.filter((old) =>
          result.some(
            (item) =>
              item.slug === old.slug &&
              item.manageable &&
              !item.core &&
              item.installed === old.installed &&
              item.package === old.package.split(':')[0],
          ),
        ),
      );
    },
    [path, busy],
  );
  const { loading, loadError, refresh } = usePolling(load, { delayMs: 0, pollMs: 0 });
  const locked = busy || pending.length > 0 || loading || !!loadError;
  const install = instance.actions.find((a) => a.id === 'add');
  const remove = instance.actions.find((a) => a.id === 'remove');
  const supportsMany = (action?: AppAction) =>
    action?.fields?.some((f) => f.key === 'extensions' && f.type === 'multiple') ?? false;
  const all = (items ?? []).map((item) => ({
    ...item,
    description: pickLocalized(item.description, locale, ''),
  }));
  const query = search.trim().toLowerCase();
  const visible = all.filter(
    (item) =>
      matches(item, filter) &&
      (!query ||
        [item.name, item.slug, item.package, item.description].some((s) =>
          s.toLowerCase().includes(query),
        )),
  );
  const catalog = new Map(
    all.filter((item) => item.package && !item.core).map((item) => [item.package, item]),
  );
  const installed = all.filter(
    (item) => item.installed && item.manageable && item.package && !item.core,
  );
  const chosen = new Map(selection.map((item) => [item.slug, item]));
  const removing = selection[0]?.installed ?? false;
  function toggle(item: AppExtensionItem) {
    if (chosen.has(item.slug)) select(selection.filter((ext) => ext.slug !== item.slug));
    else if (!selection.length || item.installed === removing) select([...selection, item]);
  }
  async function run(batch: AppExtensionItem[]) {
    if (!batch.length || locked || !isAdmin) return;
    const uninstall = batch[0].installed;
    const action = uninstall ? remove : install;
    if (
      !action ||
      batch.some((item) => !item.manageable || item.core || item.installed !== uninstall)
    )
      return;
    const label = t(uninstall ? 'apps.native.extRemove' : 'apps.native.extInstall');
    const values = batch.map((item) => (uninstall ? item.slug : item.package));
    const review =
      !uninstall && batch.some((item) => manualExtension(item.manual_on, instance.version));
    if (
      (uninstall || review || batch.length > 1 || values.some((value) => value.includes(':'))) &&
      !(await confirm({
        title: label + ' · ' + instance.app_name + ' ' + instance.version,
        description: [
          values.join(', '),
          review && t('apps.checkExtension', { version: instance.version }),
        ]
          .filter(Boolean)
          .join('\n\n'),
        confirmText: label,
        destructive: uninstall,
      }))
    )
      return;
    setPending(batch.map((item) => item.slug));
    try {
      await onRun(action, { extensions: values.join(',') });
    } finally {
      setPending([]);
      refresh();
    }
  }
  function useTemplate(values: string[]) {
    const missing = values.flatMap((value) => {
      const item = catalog.get(value.split(':')[0]);
      return item && !item.installed && item.manageable ? [{ ...item, package: value }] : [];
    });
    setFilter('available');
    setSearch('');
    select(missing);
    if (missing.length !== values.length)
      toast.info(t('apps.skippedExtensions', { count: values.length - missing.length }));
  }
  const checkable = (item: AppExtensionItem) =>
    isAdmin && item.manageable && !item.core && supportsMany(item.installed ? remove : install);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          size="sm"
          value={filter}
          aria-label={t('common.status')}
          wrapperClassName="w-auto max-w-full"
          onChange={(e) => setFilter(e.target.value as Filter)}
        >
          {(Object.keys(filters) as Filter[]).map((key) => (
            <NativeSelectOption key={key} value={key}>
              {t(filters[key])}
              {items && ' · ' + all.filter((item) => matches(item, key)).length}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <div className="relative min-w-36 flex-1">
          <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={search}
            aria-label={t('apps.native.extSearch')}
            placeholder={t('apps.native.extSearch')}
            className="h-8 pl-8"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {supportsMany(install) && !!catalog.size && (
          <SelectionTemplates
            packageId={instance.package}
            fieldKey="extensions"
            label={t('apps.tab.extensions')}
            disabled={locked}
            value={
              selection.some((item) => !item.package)
                ? ''
                : (selection.length ? selection : installed).map((item) => item.package).join(',')
            }
            optionName={(value) => catalog.get(value)?.name ?? value}
            canApply={(values) => values.every((value) => catalog.has(value.split(':')[0]))}
            onApply={useTemplate}
          />
        )}
        <RefreshButton loading={loading || busy} onClick={refresh} />
      </div>
      {!!selection.length && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/25 px-3 py-2 text-sm">
          <span className="min-w-36 flex-1 [overflow-wrap:anywhere]">
            {selection
              .map((item) => (item.package.includes(':') ? item.package : item.name))
              .join(' · ')}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={locked}
            onClick={() => select([])}
          >
            {t('apps.clearSelection')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={removing ? 'destructive' : 'default'}
            disabled={locked}
            onClick={() => void run(selection)}
          >
            {t(removing ? 'apps.native.extRemove' : 'apps.native.extInstall')} · {selection.length}
          </Button>
        </div>
      )}
      {loadError ? (
        <p role="alert" className="py-5 text-center text-sm text-destructive">
          {loadError}
        </p>
      ) : !items ? (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : (
        <ExtensionTable
          rows={visible}
          version={instance.version}
          locked={locked}
          pending={pending}
          showSelection={all.some(checkable)}
          canSelect={(item) =>
            checkable(item) && (!selection.length || item.installed === removing)
          }
          checked={(item) => chosen.has(item.slug)}
          toggle={toggle}
          actionable={(item) =>
            isAdmin && !!(item.installed ? remove : install) && !selection.length
          }
          onRun={(item) => void run([item])}
        />
      )}
    </div>
  );
}
