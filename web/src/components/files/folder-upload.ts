import { validUploadName } from './file-name';
import type { Translate } from '@/lib/i18n';
import { checkCopies, folderError, prepareUploadBatch, type Folder } from './destination';
import { ApiRequestError, errorMessage } from '@/lib/api';
import type { FileEntry } from './types';

export type Picked = Map<string, File[]>;
export type UploadGroup = {
  directory: string;
  relative: string;
  files: File[];
  blocked: Set<string>;
  error?: string;
  entries: FileEntry[];
  copies?: Map<string, string>;
};

function group(tree: Picked, path: string) {
  let files = tree.get(path);
  if (!files) {
    files = [];
    tree.set(path, files);
  }
  return files;
}

export function inputFiles(files: FileList) {
  const tree: Picked = new Map();
  for (const file of files) {
    const path = file.webkitRelativePath;
    const end = path.lastIndexOf('/');
    group(tree, end < 0 ? '' : path.slice(0, end)).push(file);
  }
  return tree;
}

async function walk(tree: Picked, entry: FileSystemEntry, parent: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    group(tree, parent).push(file);
    return;
  }
  const relative = parent ? parent + '/' + entry.name : entry.name;
  group(tree, relative); // Keep empty directories exposed by the drag-and-drop API.
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // Chromium returns at most 100 entries at a time.
  for (;;) {
    signal.throwIfAborted();
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!batch.length) break;
    for (const child of batch) await walk(tree, child, relative, signal);
  }
}

export function droppedFiles(data: DataTransfer) {
  // Snapshot all handles before the first await. DataTransfer is protected
  // after the browser has dispatched the drop/paste event.
  const items = Array.from(data.items)
    .filter((item) => item.kind === 'file')
    .map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  if (!items.some(({ entry }) => entry?.isDirectory)) return inputFiles(data.files);
  return async (signal: AbortSignal) => {
    const tree: Picked = new Map();
    for (const { entry, file } of items) {
      if (entry) await walk(tree, entry, '', signal);
      else if (file) group(tree, '').push(file);
      else throw new DOMException('Unable to read dropped file', 'NotReadableError');
    }
    return tree;
  };
}

export async function prepareFolders(
  directory: string,
  tree: Picked,
  signal: AbortSignal,
  reserved: Map<string, Set<string>>,
  t: Translate,
  targetName?: string,
) {
  const prepared = new Map<string, UploadGroup>();
  let batch: Folder[] = [];
  let count = 0;
  async function flush() {
    if (!batch.length) return;
    const result = await prepareUploadBatch(directory, batch, signal);
    for (const [index, folder] of batch.entries()) {
      const { relative } = folder;
      const row = result[index];
      const group: UploadGroup = prepared.get(relative) ?? {
        relative,
        directory,
        files: tree.get(relative)!,
        entries: [],
        blocked: new Set(),
      };
      prepared.set(relative, group);
      if ('error' in row) {
        group.error = folderError(row, t);
      } else {
        group.directory = row.path;
        group.entries.push(...row.entries);
        for (const name of row.blocked) group.blocked.add(name);
      }
    }
    batch = [];
    count = 0;
  }
  for (const [relative, files] of tree) {
    const targets = [
      ...new Set(files.map((file) => targetName ?? file.name).filter(validUploadName)),
    ];
    let offset = 0;
    do {
      if (batch.length === 64 || count === 512) await flush();
      const names = targets.slice(offset, offset + 512 - count);
      batch.push({ relative, names });
      count += names.length;
      offset += names.length;
    } while (offset < targets.length);
  }
  await flush();
  for (const group of prepared.values()) {
    if (group.error || (!group.entries.length && !group.blocked.size)) continue;
    const items = Array.from(
      new Set(group.files.map((file) => targetName ?? file.name)),
      (name) => ({ name }),
    );
    try {
      group.copies = await checkCopies(
        group.directory,
        items,
        [...group.entries, ...Array.from(group.blocked, (name) => ({ name }))],
        signal,
        reserved.get(group.directory),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403))
        throw error;
      group.error = errorMessage(error);
    }
  }
  return [...prepared.values()];
}
