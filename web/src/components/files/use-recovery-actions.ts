import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { showBatchFailures } from '@/components/common/batch-failures';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import type { FileVersion } from './types';

type Failure = {
  id: string;
  path: string;
  error: string;
  reason: 'occupied' | 'missing_parent' | 'other';
};
type Result = { processed: number; failures: Failure[]; restored: string[] };
type Action = 'restore' | 'purge' | 'clear';

export function isSnapshot(row: FileVersion) {
  return row.kind === 'history' || row.kind === 'replaced';
}

export function useRecoveryActions(
  refresh: () => void,
  onRestore: () => void,
  chooseTarget: (row: FileVersion) => void,
  resolveBatch?: (rows: FileVersion[]) => void,
) {
  const confirm = useConfirm();
  const { t } = useI18n();
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [selected, setSelected] = useState<Map<string, FileVersion>>(() => new Map());

  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function select(items: FileVersion[], checked: boolean) {
    const next = new Map(selected);
    for (const row of items) {
      if (checked) next.set(row.id, row);
      else next.delete(row.id);
    }
    if (next.size > 200) {
      toast.error(t('fs.selectionLimit', { count: 200 }));
      return;
    }
    setSelected(next);
  }

  async function run(
    action: Action,
    rows: FileVersion[],
    target?: string,
    replaceRevision?: string,
  ) {
    if (request.current) return false;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const clear = action === 'clear';
    const purge = action !== 'restore';
    let attempted = false;
    let processed = 0;
    const failures: Failure[] = [];
    const completed = new Set<string>();
    let destination = '';
    setProgress({ done: 0, total: 0 });
    try {
      const ids = clear
        ? await apiRequest<string[]>('/files/recovery?deleted_ids=true', {
            signal,
            cache: 'no-store',
          })
        : rows.map((row) => row.id);
      signal.throwIfAborted();
      const count = ids.length;
      if (!count) {
        refresh();
        return false;
      }
      const single = !clear && rows.length === 1 ? rows[0] : undefined;
      const copy = single && isSnapshot(single);
      const version = single && formatTimestamp(single.time) + ' · #' + single.id.slice(0, 8);
      const approved =
        (target && !replaceRevision) ||
        (await confirm(
          replaceRevision
            ? {
                title: t('fs.replaceTitle', { name: target! }),
                description: t('fs.transferReplaceHint', { path: target! }),
                destructive: true,
                confirmText: t('fs.replace'),
              }
            : purge
              ? {
                  title: t('fs.purgeTitle', { count }),
                  description: clear
                    ? t('fs.clearWarning')
                    : [single?.path, version, t('fs.purgeWarning')].filter(Boolean).join(' · '),
                  confirmText: t('fs.purge'),
                  destructive: true,
                }
              : {
                  title: single
                    ? t(copy ? 'fs.copyTitle' : 'fs.restoreTitle', { name: single.path })
                    : t('fs.recoverCount', { count }),
                  description: single
                    ? version + ' · ' + t(copy ? 'fs.copyDesc' : 'fs.restoreDesc')
                    : t('fs.recoverGuide'),
                  confirmText: t(copy ? 'fs.copy' : 'fs.recover'),
                },
        ));
      if (!approved || signal.aborted) return false;
      attempted = true;
      for (let start = 0; start < count; start += 200) {
        setProgress({ done: start, total: count });
        const batch = ids.slice(start, start + 200);
        signal.throwIfAborted();
        const result = await apiRequest<Result>('/files/recovery', {
          signal,
          method: 'POST',
          body: JSON.stringify({
            action: purge ? 'purge' : 'restore',
            ids: batch,
            confirm: true,
            target,
            replace_revision: replaceRevision,
          }),
        });
        signal.throwIfAborted();
        processed += result.processed;
        for (const row of result.failures) {
          const error =
            row.reason === 'occupied'
              ? t('fs.noOverwrite')
              : row.reason === 'missing_parent'
                ? t('fs.missingParent')
                : row.error;
          failures.push({ ...row, error });
        }
        if (!clear) {
          const rejected = new Set(result.failures.map((row) => row.id));
          for (const id of batch) if (!rejected.has(id)) completed.add(id);
        }
        if (count === 1) destination = result.restored[0] ?? '';
      }
      if (resolveBatch && !target && !purge && !single) {
        const conflicts = new Set(
          failures
            .filter((row) => row.reason === 'occupied' || row.reason === 'missing_parent')
            .map((row) => row.id),
        );
        if (conflicts.size) resolveBatch(rows.filter((row) => conflicts.has(row.id)));
      }
      const first = failures[0];
      if (
        !purge &&
        single &&
        (first?.reason === 'occupied' || first?.reason === 'missing_parent')
      ) {
        if (!target) chooseTarget(single);
        toast.error(first.error);
      } else if (failures.length) showBatchFailures(t, processed, failures.length, failures);
      else
        toast.success(t('common.actionCompleted'), {
          description: destination || t('common.totalCount', { total: processed }),
        });
      return !failures.length;
    } catch (err) {
      if (signal.aborted) return false;
      toast.error(errorMessage(err), {
        description: processed ? t('common.totalCount', { total: processed }) : undefined,
      });
      if (failures.length) showBatchFailures(t, processed, failures.length, failures);
      return false;
    } finally {
      request.current = null;
      if (!signal.aborted) setProgress(undefined);
      if (attempted && !signal.aborted) {
        setSelected((old) => new Map([...old].filter(([id]) => !completed.has(id))));
        refresh();
        if (!purge) onRestore();
      }
    }
  }

  return { progress, selected, select, reset: () => setSelected(new Map()), run };
}
