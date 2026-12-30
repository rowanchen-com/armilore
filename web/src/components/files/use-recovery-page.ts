import { useEffect, useMemo, useState } from 'react';
import { apiRequest, errorMessage } from '@/lib/api';
import type { FileVersion, RecoveryKind } from './types';

type Page = {
  entries: FileVersion[];
  counts: Partial<Record<RecoveryKind, number>>;
  total: number;
  start: number;
  next: string | null;
};
type Request = { endpoint: string; cursors: string[] };
type Result = { request: Request; page?: Page; error?: string };

export function useRecoveryPage(endpoint: string, delay = 0) {
  const [nav, setNav] = useState<Request>();
  const request = useMemo(
    () => ({ endpoint, cursors: nav?.endpoint === endpoint ? nav.cursors : [] }),
    [endpoint, nav],
  );
  const [result, setResult] = useState<Result>();
  const { cursors } = request;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const before = cursors.at(-1);
    const url = before ? endpoint + '&before=' + encodeURIComponent(before) : endpoint;
    const timer = window.setTimeout(() => {
      void apiRequest<Page>(url, { signal, silent: true })
        .then((page) => {
          if (signal.aborted) return;
          if (!page.entries.length && cursors.length && page.total) {
            setNav({ endpoint, cursors: cursors.slice(0, -1) });
            return;
          }
          setResult({ request, page });
        })
        .catch((err: unknown) => {
          if (!signal.aborted) setResult({ request, error: errorMessage(err) });
        });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request, endpoint, cursors, delay]);

  const current = result?.request === request ? result : undefined;
  const next = current?.page?.next;
  return {
    page: current?.page,
    error: current?.error,
    loading: !current,
    refresh: () => setNav({ endpoint, cursors }),
    previous: cursors.length
      ? () => setNav({ endpoint, cursors: cursors.slice(0, -1) })
      : undefined,
    next: next ? () => setNav({ endpoint, cursors: [...cursors, next] }) : undefined,
  };
}
