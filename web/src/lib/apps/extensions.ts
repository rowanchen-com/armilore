import type { Translate } from '@/lib/i18n';
import type {
  ExtensionCatalog,
  ExtensionInventory,
  ExtensionOrigin,
  RuntimeExtension,
} from './types';

export function splitSelection(value: string) {
  return value
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);
}

export function validPiePackage(value: string) {
  return (
    value.length <= 128 &&
    /^[a-z0-9]+(?:[._-][a-z0-9]+)*\/[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value)
  );
}

export function supportedOn(item: ExtensionCatalog['optional'][number], version?: string) {
  return (
    !version ||
    item.supported_versions.some((series) => version === series || version.startsWith(series + '.'))
  );
}

export function findExtension(catalog: ExtensionCatalog, token: string) {
  return catalog.optional.find((item) => item.name === token || item.pie === token);
}

// Catalog choices and older runtime inventories both lack explicit origins.
export function extensionOrigin(item: {
  origin?: ExtensionOrigin;
  kind?: RuntimeExtension['kind'];
  pie: string | null;
}): ExtensionOrigin {
  if (item.origin) return item.origin;
  if (item.kind === 'core' || item.kind === 'pie') return item.kind;
  return item.pie ? 'third_party' : 'official';
}

export function loadedExtensions({ loaded, builtin = [], extensions }: ExtensionInventory) {
  // Match php -m names (e.g. Zend OPcache), preserving their original casing.
  const origins = new Map(
    extensions.map((item) => [item.module.toLowerCase(), extensionOrigin(item)]),
  );
  for (const name of builtin) origins.set(name.toLowerCase(), 'builtin');
  const modules = loaded ?? [
    ...builtin,
    ...extensions.filter((item) => item.installed).map((item) => item.module),
  ];
  const unique = new Map(modules.map((name) => [name.toLowerCase(), name]));
  const groups = new Map<ExtensionOrigin, string[]>([
    ['builtin', []],
    ['core', []],
    ['official', []],
    ['third_party', []],
    ['pie', []],
  ]);
  for (const [key, name] of unique) {
    groups.get(origins.get(key) ?? 'builtin')?.push(name);
  }
  return { count: unique.size, groups: [...groups].filter(([, names]) => names.length) };
}

// Keep the draft intact across version changes. Only compatible choices go to the runner.
export function extensionSelection(value: string[], catalog: ExtensionCatalog, version?: string) {
  const selected: string[] = [];
  const skipped: string[] = [];
  for (const token of value) {
    const item = findExtension(catalog, token);
    if (item && !supportedOn(item, version)) skipped.push(token);
    else selected.push(token);
  }
  return { selected, skipped };
}

export function validExtensionSelection(value: string[], catalog: ExtensionCatalog) {
  if (value.join(',').length > 4096) return false;
  const seen = new Set<string>();
  for (const token of value) {
    const item = findExtension(catalog, token);
    if (!item && !validPiePackage(token)) return false;
    const name = item?.name ?? token;
    if (seen.has(name)) return false;
    seen.add(name);
  }
  return true;
}

export function categoryLabel(category: string, t: Translate) {
  switch (category) {
    case 'network':
      return t('apps.category.network');
    case 'data':
      return t('apps.category.data');
    case 'system':
      return t('apps.category.system');
    case 'database':
      return t('apps.category.database');
    case 'cache':
      return t('apps.category.cache');
    case 'media':
      return t('apps.category.media');
    case 'compression':
      return t('apps.category.compression');
    case 'async':
      return t('apps.category.async');
    case 'debug':
      return t('apps.category.debug');
    case 'builtin':
      return t('apps.extensions.builtin');
    case 'core':
      return t('apps.extensions.core');
    case 'custom':
      return t('apps.extensions.custom');
    default:
      return category;
  }
}
