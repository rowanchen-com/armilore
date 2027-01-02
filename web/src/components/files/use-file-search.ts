import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { ApiRequestError, apiProgress, errorMessage } from '@/lib/api';
import type { FileEntry, FileMatch } from './types';

export type SearchHit = FileEntry &
  (
    | { match_type: 'name'; line: 0 }
    | (Omit<FileMatch, 'revision'> & {
        content_revision: string;
        match_type: 'content';
        line: number;
        snippet: string;
        mark: [number, number];
      })
  );
type SearchMode = 'names' | 'content' | 'both';
export interface Options {
  query: string;
  mode: SearchMode;
  kind: string;
  extensions: string;
  recursive: boolean;
  case_sensitive: boolean;
  regex: boolean;
}

interface Results {
  items: SearchHit[];
  visited: number;
  large: number;
  binary: number;
  skipped: number;
  truncated: boolean;
}

export function useFileSearch(dir: string, showHidden: boolean) {
  const { t } = useI18n();
  const [results, setResults] = useState<Results>();
  const [state, setState] = useState<'idle' | 'running' | 'stopped' | 'complete' | 'failed'>(
    'idle',
  );
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  function stop() {
    if (!current.current) return;
    current.current.abort();
    current.current = null;
    setState('stopped');
  }
  function reset() {
    stop();
    setResults(undefined);
    setError('');
    setState('idle');
  }
  async function search(options: Options) {
    if (!options.query.trim() || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setState('running');
    setResults(undefined);
    setError('');
    const { mode, ...input } = options;
    // The final event, like each progress event, carries only new hits.
    function append(update: Results) {
      if (signal.aborted) return;
      setResults((previous) => ({
        ...update,
        items: previous ? previous.items.concat(update.items) : update.items,
      }));
    }
    try {
      const result = await apiProgress<Results, Results>(
        '/files/search',
        {
          ...input,
          dir,
          show_hidden: showHidden,
          names: mode !== 'content',
          content: mode !== 'names',
          max_results: 1000,
        },
        signal,
        append,
      );
      if (signal.aborted) return;
      append(result);
      setState('complete');
    } catch (e) {
      if (signal.aborted) return;
      setState('failed');
      if (e instanceof ApiRequestError && e.status === 429) setError(t('fs.inspectBusy'));
      else if (e instanceof ApiRequestError && e.message === 'invalid search pattern')
        setError(t('fs.patternError'));
      else setError(errorMessage(e));
    } finally {
      if (current.current === controller) current.current = null;
    }
  }
  return { results, state, error, stop, reset, search };
}
