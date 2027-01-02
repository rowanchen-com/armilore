import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';

import { ACCENTS, type Accent } from '@/config/appearance';
import { ThemeContext, type ThemeMode } from '@/hooks/use-theme';

const system = window.matchMedia('(prefers-color-scheme: dark)');
function watch(listener: () => void) {
  system.addEventListener('change', listener);
  return () => system.removeEventListener('change', listener);
}
const THEME_KEY = 'armilore_theme';
const ACCENT_KEY = 'armilore_accent_v4';

function readAccent(): Accent {
  const saved = localStorage.getItem(ACCENT_KEY);
  return ACCENTS.find(({ id }) => id === saved)?.id ?? 'ink';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, applyMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'system' || saved === 'dark' ? saved : 'light';
  });
  const prefersDark = useSyncExternalStore(watch, () => system.matches);
  const dark = mode === 'system' ? prefersDark : mode === 'dark';
  useLayoutEffect(() => localStorage.setItem(THEME_KEY, mode), [mode]);
  const [accent, setAccent] = useState(readAccent);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const fade =
      root.classList.contains('dark') !== dark &&
      !document.startViewTransition &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (fade) root.dataset.themeChanging = '';
    root.classList.toggle('dark', dark);
    root.style.removeProperty('color-scheme');
    if (!fade) return;

    const timer = window.setTimeout(() => {
      delete root.dataset.themeChanging;
    }, 220);
    return () => {
      window.clearTimeout(timer);
      delete root.dataset.themeChanging;
    };
  }, [dark]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (accent === 'ink') root.removeAttribute('data-accent');
    else root.setAttribute('data-accent', accent);
    localStorage.setItem(ACCENT_KEY, accent);
  }, [accent]);

  const setMode = useCallback((next: ThemeMode) => {
    if (
      !document.startViewTransition ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      applyMode(next);
      return;
    }
    // Capture the new palette and chart colors in the same frame.
    document.startViewTransition(() => flushSync(() => applyMode(next)));
  }, []);
  const setDark = useCallback((value: boolean) => setMode(value ? 'dark' : 'light'), [setMode]);
  const toggleDark = useCallback(() => setDark(!dark), [dark, setDark]);
  const value = useMemo(
    () => ({ mode, setMode, dark, setDark, toggleDark, accent, setAccent }),
    [mode, setMode, dark, setDark, toggleDark, accent],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
