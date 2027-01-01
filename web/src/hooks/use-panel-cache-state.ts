import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import {
  panelCacheScope,
  readPanelCache,
  writePanelCache,
  type PanelCacheCategory,
} from '@/lib/panel-cache';

// Persist user edits only. Mounting a control or clearing the browser's cache
// must not immediately write its defaults back into storage.
export function usePanelCacheState<T>(
  category: PanelCacheCategory,
  key: string | undefined,
  initial: T | (() => T),
  validate?: (value: unknown) => boolean,
): [T, Dispatch<SetStateAction<T>>] {
  const scope = panelCacheScope();
  function initialize() {
    const fallback = typeof initial === 'function' ? (initial as () => T)() : initial;
    const stored = key ? readPanelCache<T>(category, key, scope) : undefined;
    const valid = stored != null && (validate ? validate(stored) : typeof stored === typeof fallback);
    return { scope, key, category, value: valid ? stored : fallback, edited: false };
  }
  const [state, setState] = useState(initialize);
  if (state.key !== key || state.scope !== scope || state.category !== category) {
    setState(initialize());
  }
  const change = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    setState((prev) => {
      const value = typeof next === 'function' ? (next as (before: T) => T)(prev.value) : next;
      return Object.is(value, prev.value) ? prev : { ...prev, value, edited: true };
    });
  }, []);
  useEffect(() => {
    if (state.edited && state.key) {
      writePanelCache(state.category, state.key, state.value, state.scope);
    }
  }, [state]);
  return [state.value, change];
}

// Route parameters (including links to specific records) take precedence.
// Validate against the current user's visible tabs before restoring anything.
export function usePanelTab<T extends string>(
  key: string,
  requested: string | null,
  allowed: readonly T[],
  fallback: T,
): T {
  const scope = panelCacheScope();
  const preferred = useMemo(
    () => requested ?? readPanelCache<string>('tabs', key, scope),
    [key, requested, scope],
  );
  const tab = allowed.find((item) => item === preferred) ?? fallback;
  useEffect(() => {
    if (requested !== null && requested === tab) {
      writePanelCache('tabs', key, tab, scope);
    }
  }, [key, requested, tab, scope]);
  return tab;
}
