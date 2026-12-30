import type { Translate } from '@/lib/i18n';
import { apiRequest } from '@/lib/api';
import { copyNameSequence } from './file-name';
import type { FileEntry } from './types';

export type Folder = { relative: string; names: string[] };
export type Prepared = {
  path: string;
  entries: FileEntry[];
  blocked?: string[];
  capacity?: number;
};
export type Target = { name: string; is_dir?: boolean };

type FolderFailure = { error: string; reason: 'occupied' | 'denied' | 'space' | 'other' };
type BatchResult = (Prepared & { blocked: string[] }) | FolderFailure;
export function folderError(row: FolderFailure, t: Translate) {
  switch (row.reason) {
    case 'occupied':
      return t('fs.folderOccupied');
    case 'denied':
      return t('fs.folderDenied');
    case 'space':
      return t('fs.uploadSpace');
    default:
      return row.error;
  }
}

export function prepareUploadBatch(
  directory: string,
  folders: Folder[],
  signal: AbortSignal,
  includeSpace = false,
) {
  return apiRequest<BatchResult[]>('/files/uploads/folders', {
    method: 'POST',
    signal,
    body: JSON.stringify({ dir: directory, folders, partial: true, include_space: includeSpace }),
  });
}

// An empty relative path checks names without creating any directories.
// Never infer that a name is available from the visible directory page.
export async function inspectNames(
  dir: string,
  names: string[],
  signal: AbortSignal,
  createOnly = false,
) {
  const result: Prepared = { path: dir, entries: [] };
  for (let start = 0; start < names.length; start += 512) {
    signal.throwIfAborted();
    const folders = [{ relative: '', names: names.slice(start, start + 512) }];
    const [batch] = createOnly
      ? await prepareUploadBatch(dir, folders, signal, start === 0)
      : await apiRequest<Prepared[]>('/files/uploads/folders', {
          method: 'POST',
          signal,
          body: JSON.stringify({ dir, folders }),
        });
    if ('error' in batch) throw new Error(batch.error);
    if (batch.capacity !== undefined) result.capacity = batch.capacity;
    if (batch.blocked?.length) (result.blocked ??= []).push(...batch.blocked);
    result.path = batch.path;
    result.entries.push(...batch.entries);
  }
  return result;
}

// Probe only colliding names. Reserve the rest of this batch, including
// names selected by the user that already have a numeric suffix.
export async function checkCopies(
  dir: string,
  items: Target[],
  existing: Pick<FileEntry, 'name'>[],
  signal: AbortSignal,
  pending: Iterable<string> = [],
) {
  const copies = new Map<string, string>();
  if (!existing.length) return copies;
  const taken = new Set(existing.map((row) => row.name));
  const reserved = new Set([...pending, ...taken, ...items.map((row) => row.name)]);
  let conflicts = items
    .filter((item) => taken.has(item.name))
    .map((item) => ({
      name: item.name,
      next: copyNameSequence(item.name, reserved, item.is_dir),
    }));
  let windowSize = 1;
  while (conflicts.length) {
    const groups = conflicts.map((item) => ({
      item,
      probes: Array.from({ length: windowSize }, item.next),
    }));
    const names = groups.flatMap((group) => group.probes);
    const used = new Set<string>();
    for (let start = 0; start < names.length; start += 512) {
      const [found] = await prepareUploadBatch(
        dir,
        [{ relative: '', names: names.slice(start, start + 512) }],
        signal,
      );
      if ('error' in found) throw new Error(found.error);
      for (const row of found.entries) used.add(row.name);
      for (const name of found.blocked) used.add(name);
    }
    conflicts = [];
    for (const { item, probes } of groups) {
      const choice = probes.find((name) => !used.has(name));
      if (choice) copies.set(item.name, choice);
      else conflicts.push(item);
    }
    if (conflicts.length)
      windowSize = Math.min(32, windowSize * 2, Math.max(1, Math.floor(512 / conflicts.length)));
  }
  return copies;
}
