import { useEffect, useRef, useState } from 'react';
import { Stop } from '@phosphor-icons/react';
import { LogFindBar } from '@/components/logs/log-find-bar';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { apiProgress, ApiRequestError, errorMessage } from '@/lib/api';
import type { TextWindow } from './use-text-window';

type Hit = {
  start: number;
  end: number;
  from: number;
  to: number;
  wrapped: boolean;
};

interface Options {
  path: string;
  page?: TextWindow;
  disabled: boolean;
  pause: () => void;
  show: (page: TextWindow) => void;
}

export function useTextFind({ path, page, disabled, pause, show }: Options) {
  const { t, locale } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  const [active, setActive] = useState(false);
  const [term, setTerm] = useState('');
  const [sensitive, setSensitive] = useState(false);
  const [hit, setHit] = useState<Hit | null>();
  const [scanned, setScanned] = useState<number>();
  const [error, setError] = useState('');
  useEffect(() => () => current.current?.abort(), []);

  function cancel() {
    current.current?.abort();
    current.current = null;
    setScanned(undefined);
    setError('');
  }
  function reset() {
    cancel();
    setHit(undefined);
  }
  function close() {
    reset();
    setActive(false);
  }
  function open() {
    if (!page || disabled) return;
    pause();
    if (active) input.current?.select();
    else setActive(true);
  }
  async function navigate(delta: number) {
    if (disabled || !term.trim() || !page || current.current) return;
    const backwards = delta < 0;
    const cursor = backwards ? (hit?.start ?? page.end) : (hit?.end ?? page.start);
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setScanned(0);
    setError('');
    try {
      const result = await apiProgress<(Hit & { page: TextWindow }) | null, { scanned: number }>(
        '/files/preview/find',
        {
          path,
          query: term,
          cursor,
          backwards,
          case_sensitive: sensitive,
          snapshot: page.snapshot,
          revision: page.revision,
          anchor: page.anchor,
        },
        signal,
        (event) => {
          if (!signal.aborted) setScanned(event.scanned);
        },
      );
      if (signal.aborted) return;
      if (result) {
        const { page: found, ...range } = result;
        setHit(range);
        show(found);
      } else setHit(null);
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof ApiRequestError && err.status === 409) setError(t('fs.previewChanged'));
      else if (err instanceof ApiRequestError && err.status === 429) setError(t('fs.inspectBusy'));
      else if (err instanceof ApiRequestError && err.message === 'invalid text file')
        setError(t('fs.invalidText'));
      else setError(errorMessage(err));
    } finally {
      if (current.current === controller) {
        current.current = null;
        setScanned(undefined);
      }
    }
  }

  const busy = scanned !== undefined;
  const position =
    hit &&
    t('fs.seekPosition', {
      byte: (hit.start + 1).toLocaleString(locale),
      total: (page?.snapshot ?? 0).toLocaleString(locale),
    });
  const status =
    error ||
    (busy
      ? Math.floor((scanned * 100) / Math.max(1, page?.snapshot ?? 0)) + '%'
      : hit === null
        ? t('fs.noFileMatch')
        : hit
          ? (hit.wrapped ? t('fs.findWrapped') + ' · ' : '') + position
          : t('fs.fullSearch'));
  return {
    active,
    open,
    close,
    navigate,
    reset,
    highlight: hit ?? undefined,
    bar: active && (
      <LogFindBar
        inputRef={input}
        value={term}
        hint={t('fs.findFileHint')}
        maxLength={128}
        onChange={(value) => {
          reset();
          setTerm(value);
        }}
        status={status}
        disabled={busy || disabled || !term.trim()}
        navigate={navigate}
        close={close}
        controls={
          <>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-pressed={sensitive}
              title={t('fs.caseSensitive')}
              aria-label={t('fs.caseSensitive')}
              onClick={() => {
                reset();
                setSensitive(!sensitive);
                input.current?.focus();
              }}
              className="font-mono text-slate-200 hover:bg-white/10 hover:text-white aria-pressed:bg-sky-400/25 aria-pressed:text-sky-100"
            >
              Aa
            </Button>
            {busy && (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                onClick={cancel}
                className="text-slate-200 hover:bg-white/10 hover:text-white"
                title={t('common.cancel')}
                aria-label={t('common.cancel')}
              >
                <Stop />
              </Button>
            )}
          </>
        }
      />
    ),
  };
}
