import { useState, useCallback } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { TaskSummary } from '@/components/tasks/task-actions';
import type { UpdateItem } from '@/lib/apps/updates';

type Receipt = { item: UpdateItem; task: number };

const summary = '/tasks?view=summary&actions=' + encodeURIComponent(JSON.stringify(['upgrade']));

// Watch only this dialog's submissions. A quick completion must still be
// returned even when the task has fallen out of the recent history window.
export function useUpdateTasks() {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [states, setStates] = useState<Map<number, TaskSummary>>(new Map());
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const running = receipts.some(
    ({ task }) => !checked.has(task) || states.get(task)?.status === 'running',
  );
  const readTasks = useCallback(
    async (read: PollFetcher) => {
      if (!receipts.length) return;
      const ids = receipts.map(({ task }) => task);
      const rows = await read<TaskSummary[]>(
        summary + '&watch=' + encodeURIComponent(JSON.stringify(ids)),
      );
      const observed = new Set(ids);
      setStates(new Map(rows.filter((row) => observed.has(row.id)).map((row) => [row.id, row])));
      setChecked(observed);
    },
    [receipts],
  );
  const { loadError, refreshNow } = usePolling(readTasks, {
    pollMs: running ? 3000 : 0,
    delayMs: 0,
    timeoutMs: 15000,
  });
  function addReceipts(items: Receipt[]) {
    if (!items.length) return;
    setReceipts((prev) => [
      ...items.filter((item) => !prev.some((r) => r.task === item.task)),
      ...prev,
    ]);
  }
  return { receipts, addReceipts, states, checked, loadError, refreshNow };
}
