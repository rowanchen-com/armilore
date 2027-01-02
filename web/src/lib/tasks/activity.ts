export interface TaskSummary {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  progress?: number | null;
  created_at: number;
  finished_at?: number | null;
  server_time: number;
  cancellable: boolean;
  cancelling: boolean;
  retryable: boolean;
  retry_count: number;
  max_retries: number;
  retried_by: number;
}

type TaskActivityListener = () => void;

const listeners = new Set<TaskActivityListener>();

export function onTaskActivity(listener: TaskActivityListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Wake task counters after a successful request that may have queued background work. */
export function notifyTaskActivity(): void {
  for (const listener of listeners) listener();
}

type SettlementListener = (tasks: readonly TaskSummary[]) => void;
const settlementListeners = new Set<SettlementListener>();

export function onTasksSettled(listener: SettlementListener): () => void {
  settlementListeners.add(listener);
  return () => settlementListeners.delete(listener);
}

export function notifyTasksSettled(tasks: readonly TaskSummary[]): void {
  for (const listener of settlementListeners) listener(tasks);
}

// Several embedded viewers may be showing the same task at once.
const visibleLogs = new Map<number, number>();
const seen = new Set<number>();
let center: { open: boolean; active: readonly TaskSummary[] } | undefined;

export function trackTaskCenter(open: boolean, active: readonly TaskSummary[]) {
  center = { open, active };
  return () => {
    center = undefined;
  };
}

export function trackTaskLog(id: number) {
  visibleLogs.set(id, (visibleLogs.get(id) ?? 0) + 1);
  return () => {
    const remaining = (visibleLogs.get(id) ?? 1) - 1;
    if (remaining) visibleLogs.set(id, remaining);
    else visibleLogs.delete(id);
  };
}

// A detail poll may have shown the result just before the summary poll returns.
export function markTaskSeen(id: number) {
  seen.add(id);
  if (seen.size > 256) seen.delete(seen.values().next().value!);
}

export function failedTask(task: Pick<TaskSummary, 'status'>) {
  return ['failed', 'timeout', 'interrupted'].includes(task.status);
}

// A tracked job gets the full task title and log action even if an inline poll
// finishes first. Fast jobs that never appeared in a summary use their local feedback.
export function claimTaskNotice(
  task: Pick<TaskSummary, 'id' | 'status'>,
  source: 'inline' | 'summary',
) {
  const { id } = task;
  if (seen.has(id)) return false;
  const visible = center?.open || visibleLogs.has(id);
  const global = task.status === 'success' || failedTask(task);
  if (source === 'summary' && !global) return false;
  if (!visible && global && source === 'inline' && center?.active.some((row) => row.id === id))
    return false;
  markTaskSeen(id);
  return !visible;
}
