import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { apiRequest, errorMessage } from '@/lib/api';
import { invalidateQueryCache } from '@/lib/query-cache';
import {
  notifyTasksSettled,
  onTaskActivity,
  trackTaskCenter,
  type TaskSummary,
} from '@/lib/tasks/activity';

const summary = '/tasks?view=summary';
const watched = (ids: number[]) => summary + '&watch=' + encodeURIComponent(JSON.stringify(ids));

export function useTaskActivity(open: boolean, onSettled: (tasks: TaskSummary[]) => void) {
  const [active, setActive] = useState<TaskSummary[]>([]);
  const [items, setItems] = useState<TaskSummary[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const tracked = useRef(new Set<number>());
  const settle = useEffectEvent(onSettled);

  useLayoutEffect(() => trackTaskCenter(open, active), [open, active]);

  useEffect(() => {
    let timer: number | undefined;
    let request: AbortController | undefined;
    let failures = 0;

    async function poll(wake = false) {
      if (document.hidden) return;
      const current = new AbortController();
      request = current;
      const options = {
        silent: true,
        signal: AbortSignal.any([current.signal, AbortSignal.timeout(15000)]),
      };
      const previous = tracked.current;
      try {
        if (!open && !wake && !previous.size) {
          const count = await apiRequest<{ running: number }>('/tasks?view=count', options);
          if (!count.running) {
            if (!current.signal.aborted) setError('');
            failures = 0;
            return;
          }
        }
        const rows = await apiRequest<TaskSummary[]>(
          open ? summary : watched([...previous]),
          options,
        );
        // The visible history is capped. A burst of completions can push a tracked ID out.
        const ids = new Set(rows.map((task) => task.id));
        const missing = open ? [...previous].filter((id) => !ids.has(id)) : [];
        const extra = missing.length
          ? await apiRequest<TaskSummary[]>(watched(missing), options)
          : [];
        if (current.signal.aborted) return;
        const active = rows.filter((task) => task.status === 'running');
        const completed = [...rows, ...extra].filter(
          (task) => task.status !== 'running' && previous.has(task.id),
        );
        tracked.current = new Set(active.map((task) => task.id));
        setActive(active);
        if (open) setItems(rows);
        setError('');
        failures = 0;
        if (completed.length) {
          invalidateQueryCache(['/tasks']);
          notifyTasksSettled(completed);
          settle(completed);
        }
      } catch (err) {
        if (current.signal.aborted) return;
        failures++;
        setError(errorMessage(err));
      } finally {
        if (!current.signal.aborted) {
          const retry = Math.min(30000, 2000 * 2 ** Math.min(failures - 1, 4));
          timer = window.setTimeout(poll, failures ? retry : tracked.current.size ? 1750 : 30000);
        }
      }
    }

    function stop() {
      window.clearTimeout(timer);
      request?.abort();
    }
    function wake() {
      stop();
      void poll(true);
    }
    const unsubscribe = onTaskActivity(wake);
    void poll();
    document.addEventListener('visibilitychange', wake);
    return () => {
      unsubscribe();
      stop();
      document.removeEventListener('visibilitychange', wake);
    };
  }, [open, revision]);

  return {
    active,
    items,
    error,
    refresh: () => setRevision((value) => value + 1),
    reset: () => setItems(undefined),
  };
}
