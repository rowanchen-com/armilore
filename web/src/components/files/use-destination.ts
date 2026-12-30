import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { ApiRequestError, errorMessage } from '@/lib/api';
import { checkCopies, inspectNames, type Prepared, type Target } from './destination';

// Create and exclusive also check reserved names and capacity. Direct
// extraction must keep member names, so it never probes alternative names.
type Mode = 'copies' | 'create' | 'exclusive';
type Result = {
  directory: string;
  items: Target[];
  mode: Mode;
  list?: Prepared;
  copies?: Map<string, string>;
  error?: string;
};

export function useDestination(
  directory: string,
  targets: Target[] | string,
  mode: Mode,
  delay = 180,
) {
  const { t } = useI18n();
  const items = useMemo(
    () => (typeof targets === 'string' ? (targets ? [{ name: targets }] : []) : targets),
    [targets],
  );
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    if (!directory || !items.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      void inspectNames(
        directory,
        items.map((item) => item.name),
        signal,
        mode !== 'copies',
      )
        .then(async (list) => {
          const copies =
            mode !== 'exclusive'
              ? await checkCopies(
                  list.path,
                  items,
                  [...list.entries, ...(list.blocked ?? []).map((name) => ({ name }))],
                  signal,
                )
              : undefined;
          if (!signal.aborted) setResult({ directory, items, mode, list, copies });
        })
        .catch((err: unknown) => {
          if (!signal.aborted)
            setResult({
              directory,
              items,
              mode,
              error:
                err instanceof ApiRequestError && err.status === 404
                  ? t('fs.missingParent')
                  : errorMessage(err),
            });
        });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [directory, items, mode, delay, revision, t]);
  const current =
    result?.directory === directory && result.items === items && result.mode === mode
      ? result
      : undefined;
  return {
    list: current?.list,
    copies: current?.copies,
    error: current?.error,
    refresh: () => {
      setResult(undefined);
      setRevision((n) => n + 1);
    },
    busy: !!directory && !!items.length && !current,
  };
}
