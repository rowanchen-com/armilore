import { useEffect, useState } from 'react';
import { apiRequest, ApiRequestError, errorMessage } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';

export interface TextWindow {
  start: number;
  end: number;
  snapshot: number;
  size: number;
  anchor: string;
  replaced: boolean;
  revision: string;
  partial: boolean;
  content: string;
  edit_limit: number;
}
type Action = 'head' | 'tail' | 'previous' | 'next' | 'follow' | 'seek';
type Request = { action: Action; params: Record<string, string> };
type Page = TextWindow & { position: 'top' | 'bottom'; target?: number };

export function useTextWindow(path: string, tail: boolean) {
  const { t } = useI18n();
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const [request, setRequest] = useState<Request | null>((): Request =>
    tail ? { action: 'tail', params: {} } : { action: 'head', params: { start: '0' } },
  );
  const following = request?.action === 'follow' && !error;
  function go(action: Exclude<Action, 'seek'> | number) {
    const params: Record<string, string> = {};
    if (action === 'head') params.start = '0';
    if (page && action !== 'head' && action !== 'tail') {
      params.snapshot = String(page.snapshot);
      params.anchor = page.anchor;
      params.revision = page.revision;
      if (action === 'previous') params.before = String(page.start);
      if (action === 'next') params.start = String(page.end);
      if (typeof action === 'number') params.seek = String(action);
    }
    setLoading(true);
    setError(undefined);
    setRequest({ action: typeof action === 'number' ? 'seek' : action, params });
  }
  function follow(active: boolean) {
    if (active) go('follow');
    else {
      setRequest(null);
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { action, params } = request;
    const live = action === 'follow';
    const query = new URLSearchParams({ path, ...params });
    let timer: number | undefined;
    let pending = false;
    let failed = false;
    let interruptions = 0;
    async function read() {
      if (pending || failed || signal.aborted || (live && document.hidden)) return;
      pending = true;
      try {
        const result = await apiRequest<TextWindow | { unchanged: true }>(
          '/files/preview?' + query,
          { signal, cache: 'no-store' },
        );
        if (signal.aborted) return;
        interruptions = 0;
        if (!('unchanged' in result)) {
          if (live) {
            query.set('poll', 'true');
            query.set('snapshot', String(result.snapshot));
            query.set('anchor', result.anchor);
            query.set('revision', result.revision);
          }
          setPage((previous) => ({
            ...result,
            target: action === 'seek' ? Number(params.seek) : undefined,
            position: action === 'tail' || live ? 'bottom' : 'top',
            replaced: live && (result.replaced || !!previous?.replaced),
          }));
        }
      } catch (err) {
        if (signal.aborted) return;
        // A rotated log can briefly disappear between rename and creation.
        if (
          live &&
          err instanceof ApiRequestError &&
          (err.status === 409 || err.status === 404) &&
          interruptions++ < 2
        )
          return;
        failed = true;
        setError(err instanceof Error ? err : new Error(errorMessage(err)));
      } finally {
        pending = false;
        if (!signal.aborted) {
          setLoading(false);
          if (live && !failed && !document.hidden) timer = window.setTimeout(read, 2500);
        }
      }
    }
    function visibility() {
      window.clearTimeout(timer);
      if (!document.hidden) void read();
    }
    if (live) document.addEventListener('visibilitychange', visibility);
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [path, request]);

  const message =
    error instanceof ApiRequestError && error.status === 409
      ? t('fs.previewChanged')
      : error?.message === 'invalid text file'
        ? t('fs.invalidText')
        : error && errorMessage(error);
  function show(found: TextWindow) {
    setRequest(null);
    setError(undefined);
    setLoading(false);
    setPage({ ...found, position: 'top' });
  }
  return { page, loading, following, follow, go, message, show };
}
