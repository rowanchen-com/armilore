import { api, errorMessage } from '@/lib/api';
import type { InstalledAppInstance } from './types';

export type UpdateItem = InstalledAppInstance & {
  update: NonNullable<InstalledAppInstance['update']>;
};

export function hasUpdate(item: InstalledAppInstance): item is UpdateItem {
  return (
    !!item.update &&
    !item.capabilities.includes('runtime.fastcgi') &&
    item.versions.includes(item.update.version)
  );
}

// A refreshed catalog or a different version must never inherit a checked row.
export function updateKey(item: UpdateItem) {
  return [item.install_id, item.update.current, item.update.version].join('/');
}

export function updateTitle(item: UpdateItem) {
  return item.name && item.name !== item.package
    ? `${item.app_name} · ${item.name}`
    : item.app_name;
}

export function setIgnored(item: UpdateItem) {
  const { current, version, ignored } = item.update;
  return api.put(`/apps/installed/${item.install_id}/update`, {
    current,
    version,
    ignored: !ignored,
  });
}

export async function submitUpdates(items: UpdateItem[], backup: boolean) {
  const results = await Promise.allSettled(
    items.map((item) =>
      api.post<{ id: number }>(`/apps/installed/${item.install_id}/operate`, {
        action: 'upgrade',
        version: item.update.version,
        expected_version: item.update.current,
        recommended: true,
        backup,
        pull_image: true,
      }),
    ),
  );
  const failures: Record<string, string> = {};
  const receipts: { item: UpdateItem; task: number }[] = [];
  results.forEach((result, i) => {
    const item = items[i];
    if (result.status === 'fulfilled') receipts.push({ item, task: result.value.id });
    else failures[updateKey(item)] = errorMessage(result.reason);
  });
  return { receipts, failures };
}
