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
