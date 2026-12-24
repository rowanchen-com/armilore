import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { ACCENTS, DEFAULT_ACCENT, ThemeContext, type Accent } from '@/contexts/theme-context';

const THEME_KEY = 'armilore_theme';
const ACCENT_KEY = 'armilore_accent';

function readStoredAccent(): Accent {
  const saved = localStorage.getItem(ACCENT_KEY);
  return (ACCENTS as readonly string[]).includes(saved ?? '') ? (saved as Accent) : DEFAULT_ACCENT;
}

/** Applies the color scheme (`.dark`) and accent (`data-accent`) to `<html>` and persists both. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [dark, setDark] = useState(() => localStorage.getItem(THEME_KEY) === 'dark');
  const [accent, setAccent] = useState<Accent>(readStoredAccent);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    const root = document.documentElement;
    if (accent === DEFAULT_ACCENT) root.removeAttribute('data-accent');
    else root.setAttribute('data-accent', accent);
    localStorage.setItem(ACCENT_KEY, accent);
  }, [accent]);

  const toggleDark = useCallback(() => setDark((value) => !value), []);
  const value = useMemo(
    () => ({ dark, setDark, toggleDark, accent, setAccent }),
    [dark, toggleDark, accent],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
