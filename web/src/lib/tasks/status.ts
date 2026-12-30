import { apiRequest, ApiRequestError } from '@/lib/api';
import type { Translate } from '@/lib/i18n';

export type SubmittedTask = { task_id: number; replayed?: boolean };

export interface TaskSnapshot {
  id: number;
  output: string;
  status: string;
  progress?: number | null;
  cancelling?: boolean;
  retrying?: boolean;
}

export function taskFailure(status: string, t: Translate) {
  switch (status) {
    case 'timeout':
      return t('status.timeout');
    case 'cancelled':
      return t('status.cancelled');
    case 'interrupted':
      return t('tasks.interrupted');
    case 'unknown':
      return t('logs.taskUnknown') + ' · ' + t('sql.timeout');
    default:
      return t('apps.actionFailed');
  }
}

// A task can spend hours copying a database. Only the worker knows its deadline.
// Closing a view stops observation without cancelling work on the server.
export async function waitForTaskWithOutput(
  taskId: number,
  isClosed: () => boolean,
  onUpdate: (snapshot: TaskSnapshot) => void,
): Promise<TaskSnapshot | undefined> {
  let failures = 0;
  let delay = 800;
  let previous: TaskSnapshot = { id: taskId, status: 'running', output: '' };
  while (!isClosed()) {
    let task: TaskSnapshot;
    try {
      task = await apiRequest<TaskSnapshot>('/tasks/' + taskId + '?full=true', {
        silent: true,
        signal: AbortSignal.timeout(20000),
      });
      failures = 0;
    } catch (error) {
      if (isClosed()) return;
      if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) throw error;
      failures++;
      const unknown = { ...previous, status: 'unknown', cancelling: false, retrying: true };
      if (failures === 1) onUpdate(unknown);
      const retryMs = Math.min(30000, 1000 * 2 ** Math.min(failures - 1, 5));
      await new Promise<void>((resolve) => window.setTimeout(resolve, retryMs));
      continue;
    }
    if (isClosed()) return;
    onUpdate(task);
    if (task.status !== 'running') return task;
    delay = task.output === previous.output ? Math.min(5000, delay + 400) : 800;
    previous = task;
    await new Promise<void>((resolve) =>
      window.setTimeout(resolve, document.hidden ? 10000 : delay),
    );
  }
}
