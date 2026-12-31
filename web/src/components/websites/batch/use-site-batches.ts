import { useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { TaskSummary } from '@/components/tasks/task-actions';
import type { Website } from '../types';
import type { BatchReport } from './operations';

const recentPath =
  '/tasks?view=summary&actions=' + encodeURIComponent(JSON.stringify(['website.batch']));

export function useSiteBatches(active: boolean, visible: Website[], reload: () => Promise<void>) {
  const [picked, setPicked] = useState(new Set<number>());
  // Only visible sites can be submitted. A filter change never adds hidden targets.
  const selected = visible.filter((site) => picked.has(site.id));
  const [draft, setDraft] = useState<Website[]>();
  const [params, setParams] = useSearchParams();
  const batch = params.get('batch');
  const id = Number(batch);
  const current = active && Number.isSafeInteger(id) && id > 0 ? id : undefined;
  const history = active && (batch === 'recent' || current !== undefined);
  const [recent, setRecent] = useState<TaskSummary[]>([]);
  const [report, setReport] = useState<BatchReport>();
  const [activeReport, setActiveReport] = useState<BatchReport>();
  const tracked = useRef<number>(undefined);
  const running = recent.find((item) => item.status === 'running');
  const busyIds = new Set<number>();
  if (running && activeReport?.id === running.id) {
    for (const row of activeReport.rows) {
      if (row.id !== null && (row.stage === 'pending' || row.stage === 'running')) {
        busyIds.add(row.id);
      }
    }
  }
  const visibleReport = report?.id === current ? report : undefined;
  const busy = !!running;
  const fetchReport = useCallback(
    async (read: PollFetcher, signal: AbortSignal) => {
      if (!active) return;
      const tasks = await read<TaskSummary[]>(recentPath);
      const live = tasks.find((item) => item.status === 'running')?.id;
      // Commit the terminal report before stopping the poll interval. Stopping
      // the interval aborts an in-flight request, including its detail request.
      try {
        const detail = (id: number) => read<BatchReport>('/websites/batches/' + id);
        const activeBatch = live ? await detail(live) : undefined;
        setActiveReport(activeBatch);
        if (current) setReport(current === live ? activeBatch : await detail(current));
      } finally {
        if (!signal.aborted) {
          setRecent(tasks);
          if (tracked.current && live !== tracked.current) void reload();
          tracked.current = live;
        }
      }
    },
    [active, current, reload],
  );
  const { refresh, loading, loadError } = usePolling(fetchReport, {
    delayMs: 0,
    pollMs: active && busy ? 2400 : 0,
    paused: !active,
  });
  function openReport(id?: number) {
    const next = new URLSearchParams(params);
    next.set('batch', id ? String(id) : 'recent');
    setReport(undefined);
    setParams(next, { replace: true });
    if (id === current) refresh();
  }
  function submitted(id: number) {
    setDraft(undefined);
    setPicked(new Set());
    tracked.current = id;
    openReport(id);
  }
  function close() {
    const next = new URLSearchParams(params);
    next.delete('batch');
    setParams(next, { replace: true });
    setReport(undefined);
  }
  function selectAll(checked: boolean) {
    setPicked(new Set(checked ? visible.slice(0, 100).map((s) => s.id) : []));
  }
  function selectPage(page: Website[], checked: boolean) {
    const next = new Set(selected.map((site) => site.id));
    for (const site of page) {
      if (!checked) next.delete(site.id);
      else if (next.size < 100) next.add(site.id);
    }
    setPicked(next);
  }
  function select(id: number, checked: boolean) {
    const next = new Set(selected.map((s) => s.id));
    if (checked) next.add(id);
    else next.delete(id);
    setPicked(next);
  }
  return {
    picked,
    selected,
    select,
    selectAll,
    selectPage,
    draft,
    setDraft,
    history,
    openReport,
    close,
    submitted,
    current,
    report: visibleReport,
    refresh,
    loading,
    loadError,
    recent,
    running,
    busyIds,
  };
}
