import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { flushSync } from 'react-dom';

import { ACCENTS, LAYOUTS, type Accent, type LayoutMode } from '@/config/appearance';
import { ThemeContext } from '@/hooks/use-theme';

const THEME_KEY = 'armilore_theme';
const ACCENT_KEY = 'armilore_accent_v4';
const LAYOUT_KEY = 'armilore_layout_v1';

function readPreference<T extends string>(
  key: string,
  options: readonly { id: T }[],
  fallback: T,
): T {
  const saved = localStorage.getItem(key);
  return options.find(({ id }) => id === saved)?.id ?? fallback;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [dark, applyDark] = useState(() => localStorage.getItem(THEME_KEY) === 'dark');
  const [accent, setAccent] = useState<Accent>(() => readPreference(ACCENT_KEY, ACCENTS, 'ink'));
  const [layout, setLayout] = useState<LayoutMode>(() =>
    readPreference(LAYOUT_KEY, LAYOUTS, 'inset'),
  );

  useLayoutEffect(() => {
    const root = document.documentElement;
    const fade =
      root.classList.contains('dark') !== dark &&
      !document.startViewTransition &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (fade) root.dataset.themeChanging = '';
    root.classList.toggle('dark', dark);
    root.style.removeProperty('color-scheme');
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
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

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-layout', layout);
    localStorage.setItem(LAYOUT_KEY, layout);
  }, [layout]);

  const setDark = useCallback((next: SetStateAction<boolean>) => {
    if (
      !document.startViewTransition ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      applyDark(next);
      return;
    }
    // Capture the new palette and chart colors in the same frame.
    document.startViewTransition(() => flushSync(() => applyDark(next)));
  }, []);
  const toggleDark = useCallback(() => setDark((value) => !value), [setDark]);
  const value = useMemo(
    () => ({ dark, setDark, toggleDark, accent, setAccent, layout, setLayout }),
    [dark, setDark, toggleDark, accent, layout],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
