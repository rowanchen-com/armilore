import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DialogPresence } from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { useI18n } from '@/hooks/use-i18n';
import type { TransferItem } from '@/lib/files/transfer';
import type { SubmittedTask } from '@/lib/tasks/status';
import { inspectNames } from './destination';
import { TransferDialog } from './transfer-dialog';
import type { FileTransfer } from './use-transfer-plan';
import type { TransferAction } from './types';

export type TransferQueued = (
  task: SubmittedTask,
  transfer: FileTransfer,
  directory: string,
) => void;

function split(path: string) {
  const separator = path.startsWith('/') ? '/' : '\\';
  const index = path.lastIndexOf(separator);
  const parent = path.slice(0, separator === '\\' && index === 2 ? 3 : index) || separator;
  return { parent, name: path.slice(index + 1) };
}

// A retry is always a fresh review. Only replay the previous filenames;
// overwrite consent never crosses a task boundary.
export function TransferRetry({
  rows,
  action,
  destination,
  onQueued,
}: {
  rows: TransferItem[];
  action: TransferAction;
  destination: string;
  onQueued: TransferQueued;
}) {
  const { t } = useI18n();
  const [transfer, setTransfer] = useState<FileTransfer>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  async function review() {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const from = split(rows[0].source).parent;
    const sources = rows.filter((row) => split(row.source).parent === from);
    const names = sources.map((row) => split(row.source).name);
    try {
      const list = await inspectNames(from, names, signal, true);
      if (signal.aborted) return;
      const fresh = new Map(list.entries.map((entry) => [entry.path, entry]));
      const retryNames = new Map<string, string>();
      const skipped: string[] = [];
      const items = rows.flatMap((row) => {
        const entry = fresh.get(row.source);
        const target = split(row.target);
        if (
          !entry ||
          !row.revision ||
          entry.revision !== row.revision ||
          target.parent !== destination
        ) {
          skipped.push(row.source);
          return [];
        }
        retryNames.set(row.source, target.name);
        return [entry];
      });
      setUnavailable(skipped);
      if (skipped.length) toast.warning(t('fs.transferUnavailable', { count: skipped.length }));
      if (items.length) setTransfer({ action, from, items, retryNames });
    } catch (err) {
      if (!signal.aborted) throw err;
    }
  }
  if (!rows.length || !destination || !rows.some((item) => item.revision)) return null;
  return (
    <>
      <AsyncButton size="sm" variant="outline" onClick={review}>
        {t('fs.transferRetry', { count: rows.length })}
      </AsyncButton>
      {unavailable.length > 0 && (
        <details className="text-xs text-amber-800 dark:text-amber-300">
          <summary className="cursor-pointer">
            {t('fs.transferUnavailable', { count: unavailable.length })}
          </summary>
          {unavailable.map((path) => (
            <p className="break-all font-mono" key={path}>
              {path}
            </p>
          ))}
        </details>
      )}
      <DialogPresence>
        {transfer && (
          <TransferDialog
            transfer={transfer}
            directory={destination}
            onClose={() => setTransfer(undefined)}
            onQueued={(task, dir) => {
              setTransfer(undefined);
              onQueued(task, transfer, dir);
            }}
          />
        )}
      </DialogPresence>
    </>
  );
}
