import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import type { TransferQueued } from '@/components/files/transfer-retry';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { ApiRequestError } from '@/lib/api';
import type { SubmittedTask } from '@/lib/tasks/status';

type Settled = (output: string) => void;

// The task dialog polls its own job. Once it is closed, refresh the owning list
// when that job settles without keeping a second log stream open.
export function useTaskJobs(
  initialAction?: string,
  files?: { onTransfer: TransferQueued; onRestore: () => void },
) {
  const { t } = useI18n();
  const [open, setOpen] = useState<number | null>(null);
  const [active, setActive] = useState<number[]>([]);
  const [version, refresh] = useState(0);
  const listeners = useRef(new Map<number, Settled>());
  function submitted({ task_id: id, replayed }: SubmittedTask, onSettled?: Settled) {
    if (onSettled) listeners.current.set(id, onSettled);
    setActive((items) => (items.includes(id) ? items : [...items, id]));
    setOpen(id);
    refresh((n) => n + 1);
    toast.info(t(replayed ? 'jobs.existing' : 'jobs.queued') + ' #' + id);
  }
  const finished = useCallback((id: number, output = '') => {
    const listener = listeners.current.get(id);
    listeners.current.delete(id);
    listener?.(output);
    setActive((items) => items.filter((item) => item !== id));
    refresh((n) => n + 1);
  }, []);
  const watch = useCallback(
    async (read: PollFetcher) => {
      for (const id of active) {
        if (id === open) continue;
        try {
          const task = await read<{ status: string; output: string }>(
            '/tasks/' + id + (listeners.current.has(id) ? '?full=true' : ''),
          );
          if (task.status !== 'running') finished(id, task.output);
        } catch (error) {
          if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status))
            finished(id);
          else throw error;
        }
      }
    },
    [active, open, finished],
  );
  usePolling(watch, { pollMs: active.some((id) => id !== open) ? 3000 : 0 });
  return {
    version,
    active,
    open,
    submitted,
    show: setOpen,
    close: () => setOpen(null),
    complete: finished,
    dialog: (
      <TaskLogDialog
        taskId={open}
        initialAction={initialAction}
        {...files}
        onCompleted={(_, output) => open !== null && finished(open, output)}
        onClose={() => setOpen(null)}
      />
    ),
  };
}
