import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { flushSync } from 'react-dom';

import { ACCENTS, type Accent } from '@/config/appearance';
import { ThemeContext } from '@/hooks/use-theme';

const THEME_KEY = 'armilore_theme';
const ACCENT_KEY = 'armilore_accent_v4';

function readAccent(): Accent {
  const saved = localStorage.getItem(ACCENT_KEY);
  return ACCENTS.find(({ id }) => id === saved)?.id ?? 'ink';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [dark, applyDark] = useState(() => localStorage.getItem(THEME_KEY) === 'dark');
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
    () => ({ dark, setDark, toggleDark, accent, setAccent }),
    [dark, setDark, toggleDark, accent],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
