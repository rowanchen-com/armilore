import { useMemo, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { validFileName } from './file-name';
import { useDestination } from './use-destination';
import type { FileEntry, TransferAction } from './types';

export type FileTransfer = {
  action: TransferAction;
  items: FileEntry[];
  from: string;
  retryNames?: Map<string, string>;
};
export type Decision = 'keep' | 'rename' | 'skip' | 'replace';
type Choice = { mode: Decision; name?: string; revision?: string };
export type Collision = {
  row: FileEntry;
  existing?: FileEntry;
  alternative: string;
  replaceable: boolean;
  mode: Decision;
  name: string;
};

export function useTransferPlan(
  { action, items, from, retryNames }: FileTransfer,
  directory: string,
) {
  const { t } = useI18n();
  const [target, setTarget] = useState(directory);
  const [draft, setDraft] = useState<string>();
  const [choices, setChoices] = useState(new Map<string, Choice>());
  const single = items.length === 1 ? items[0] : undefined;
  const candidate = draft ?? (single && (retryNames?.get(single.path) ?? single.name)) ?? '';
  const invalidName = !!single && !validFileName(candidate);
  const targets = useMemo(
    () =>
      items.map((row) => ({
        name: single ? candidate : (retryNames?.get(row.path) ?? row.name),
        is_dir: row.is_dir,
      })),
    [single, candidate, items, retryNames],
  );
  const lookup = useDestination(
    target.trim() && !invalidName ? target : '',
    targets,
    'create',
    target === directory && draft === undefined ? 0 : 200,
  );
  const destination = lookup.list?.path;
  const same =
    action === 'move' &&
    from === destination &&
    targets.some((row, index) => row.name === items[index].name);
  const nested =
    !!destination &&
    items.some(
      (row) =>
        row.is_dir &&
        (destination === row.path ||
          destination.startsWith(row.path + (row.path.startsWith('/') ? '/' : '\\'))),
    );
  const issue = !target.trim()
    ? t('fs.missingParent')
    : invalidName
      ? t('fs.fetchNameError')
      : same
        ? t('fs.sameFolder')
        : nested
          ? t('fs.insideSource')
          : lookup.error;

  const conflicts = useMemo(() => {
    const result = new Map<string, Collision>();
    const existing = new Map(lookup.list?.entries.map((row) => [row.name, row]));
    const sources = new Set(items.map((row) => row.path));
    for (const [index, row] of items.entries()) {
      const name = targets[index].name;
      const alternative = lookup.copies?.get(name);
      if (!alternative) continue;
      const file = existing.get(name);
      const replaceable =
        !row.is_dir &&
        !!file?.revision &&
        !file.is_dir &&
        !sources.has(file.path) &&
        file.revision !== row.revision;
      const choice = choices.get(row.path);
      // Refreshing a listing must never authorize overwriting a new version.
      const mode =
        choice?.mode === 'replace' && (!replaceable || choice.revision !== file?.revision)
          ? 'keep'
          : (choice?.mode ?? 'keep');
      result.set(row.path, {
        row,
        existing: file,
        alternative,
        replaceable,
        mode,
        name:
          mode === 'rename' ? (choice?.name ?? alternative) : mode === 'keep' ? alternative : name,
      });
    }
    return result;
  }, [items, targets, choices, lookup.list, lookup.copies]);

  function choose(rows: Collision[], mode: Decision, name?: string) {
    setChoices((old) => {
      const next = new Map(old);
      for (const item of rows) {
        if (mode === 'replace' && !item.replaceable) continue;
        next.set(item.row.path, {
          mode,
          name: name ?? old.get(item.row.path)?.name,
          revision: mode === 'replace' ? (item.existing?.revision ?? undefined) : undefined,
        });
      }
      return next;
    });
  }

  // Only custom names require another lookup. Automatic suggestions already
  // reserve names across the entire selection, including off-screen entries.
  const custom = useMemo(
    () =>
      Array.from(conflicts.values())
        .filter(
          (item) =>
            item.mode === 'rename' && item.name !== item.alternative && validFileName(item.name),
        )
        .map(({ name }) => ({ name })),
    [conflicts],
  );
  const probe = useDestination(destination ?? '', custom, 'exclusive');
  const taken = new Set([
    ...(probe.list?.blocked ?? []),
    ...(probe.list?.entries.map((row) => row.name) ?? []),
  ]);
  const names = new Map<string, string>();
  const replacements = new Map<string, string>();
  const problems = new Map<string, string>();
  const reserved = new Map<string, string>();
  const ready = items.filter((row, index) => {
    const item = conflicts.get(row.path);
    if (item?.mode === 'skip') return false;
    const name = item?.name ?? targets[index].name;
    if (item?.mode === 'replace' && item.existing?.revision) {
      replacements.set(row.path, item.existing.revision);
    }
    if (item?.mode === 'rename') {
      if (!validFileName(name)) problems.set(row.path, t('fs.fetchNameError'));
      else if (taken.has(name)) problems.set(row.path, t('fs.noOverwrite'));
    }
    const other = reserved.get(name);
    if (other) {
      const message = t('fs.duplicateTarget', { name });
      problems.set(row.path, message);
      problems.set(other, message);
    }
    reserved.set(name, row.path);
    if (name !== row.name) names.set(row.path, name);
    return true;
  });

  function changeTarget(path: string) {
    if (path === target) return;
    setTarget(path);
    setChoices(new Map());
  }
  function changeName(name: string) {
    setDraft(name);
    setChoices(new Map());
  }
  const busy = lookup.busy || probe.busy;
  const error = issue || probe.error;
  return {
    target,
    changeTarget,
    single,
    candidate,
    changeName,
    invalidName,
    destination,
    busy,
    error,
    locationError: issue,
    canRefresh: !!lookup.error || !!probe.error,
    ready,
    names,
    replacements,
    conflicts,
    choose,
    problems,
    blocked: !destination || busy || !!error || !ready.length || problems.size > 0,
    refresh: () => {
      setChoices(
        (current) => new Map([...current].filter(([, choice]) => choice.mode !== 'replace')),
      );
      lookup.refresh();
    },
  };
}
