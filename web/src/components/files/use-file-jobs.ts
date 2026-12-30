import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { TransferQueued } from './transfer-retry';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import type { SubmittedTask } from '@/lib/tasks/status';

export function useFileJobs(dir: string, onDone: () => void, onTransfer: TransferQueued) {
  const [action, setAction] = useState('files.download');
  const jobs = useTaskJobs(action, { onTransfer, onRestore: onDone });
  const destinations = useRef(new Map<number, string[]>());
  const refresh = useEffectEvent(() => void onDone());
  useEffect(() => {
    let changed = false;
    for (const [id, target] of destinations.current) {
      if (jobs.active.includes(id)) continue;
      destinations.current.delete(id);
      if (target.includes(dir)) changed = true;
    }
    if (changed) refresh();
  }, [jobs.active, dir]);

  return {
    submitted: (
      task: SubmittedTask,
      type: 'files.download' | 'files.compress' | 'files.extract' | 'files.copy' | 'files.move',
      target: string | string[] = dir,
      onSettled?: (output: string) => void,
    ) => {
      destinations.current.set(task.task_id, Array.isArray(target) ? target : [target]);
      setAction(type);
      jobs.submitted(task, onSettled);
    },
    dialog: jobs.dialog,
  };
}
