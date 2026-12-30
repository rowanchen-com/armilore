import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { TaskSummary } from '@/components/tasks/task-actions';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

const summary =
  '/tasks?view=summary&actions=' + encodeURIComponent(JSON.stringify(['website.clone']));

// Rejoin background clones on a page visit. Only the open log window polls while visible.
export function useSiteClones(active: boolean, reload: () => Promise<void>) {
  const { t } = useI18n();
  const [log, showLog] = useState<number | null>(null);
  const [running, setRunning] = useState<TaskSummary[]>([]);
  const [issues, setIssues] = useState<TaskSummary[]>([]);
  const [queued, setQueued] = useState(false);
  const tracked = useRef(new Set<number>());
  const viewed = useRef(new Set<number>());
  const watching = active && log === null;

  const dismiss = (id: number) => setIssues((rows) => rows.filter((row) => row.id !== id));
  const onCompleted = () => {
    if (log !== null) {
      viewed.current.add(log);
      dismiss(log);
    }
  };
  const onQueued = (id: number) => {
    // A fast clone may finish before the first poll after the log dialog closes.
    tracked.current.add(id);
    setQueued(true);
    showLog(id);
  };
  const readTasks = useCallback(
    async (read: PollFetcher) => {
      if (!watching) return;
      const previous = tracked.current;
      const watch = encodeURIComponent(JSON.stringify([...previous]));
      const clones = await read<TaskSummary[]>(summary + '&watch=' + watch);
      const current = clones.filter((task) => task.status === 'running');
      const next = new Set(current.map((task) => task.id));
      const completed = clones.filter(
        (task) =>
          task.status !== 'running' && previous.has(task.id) && !viewed.current.has(task.id),
      );
      for (const task of completed) {
        if (task.status === 'success')
          toast.success(t('clone.title') + ' · ' + task.target + ' · ' + t('status.success'));
      }
      const failed = completed.filter((task) => task.status !== 'success');
      if (failed.length) setIssues((rows) => [...failed, ...rows]);
      tracked.current = next;
      viewed.current.clear();
      setQueued(false);
      setRunning(current);
      // Refresh even if an administrator cleared finished task history.
      if ([...previous].some((id) => !next.has(id))) void reload();
    },
    [watching, reload, t],
  );
  const { loadError, refresh } = usePolling(readTasks, {
    pollMs: running.length || queued ? 4000 : 0,
    paused: !watching,
    delayMs: 0,
  });
  return { running, issues, loadError, refresh, log, showLog, onCompleted, onQueued, dismiss };
}
