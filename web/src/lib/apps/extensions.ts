import type { Translate } from '@/lib/i18n';
import type { ExtensionCatalog } from './types';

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

function findExtension(catalog: ExtensionCatalog, token: string) {
  return catalog.optional.find((item) => item.name === token || item.pie === token);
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
    case 'core':
      return t('apps.extensions.core');
    case 'custom':
      return t('apps.extensions.custom');
    default:
      return category;
  }
}
