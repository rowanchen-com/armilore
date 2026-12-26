import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  ACCENTS,
  DEFAULT_ACCENT,
  DEFAULT_LAYOUT,
  LAYOUTS,
  ThemeContext,
  type Accent,
  type LayoutMode,
} from '@/contexts/theme-context';

const THEME_KEY = 'armilore_theme';
const ACCENT_KEY = 'armilore_accent_v4';
const LAYOUT_KEY = 'armilore_layout_v1';

function readStoredAccent(): Accent {
  const saved = localStorage.getItem(ACCENT_KEY);
  return (ACCENTS as readonly string[]).includes(saved ?? '') ? (saved as Accent) : DEFAULT_ACCENT;
}

function readStoredLayout(): LayoutMode {
  const saved = localStorage.getItem(LAYOUT_KEY);
  return (LAYOUTS as readonly string[]).includes(saved ?? '')
    ? (saved as LayoutMode)
    : DEFAULT_LAYOUT;
}

/** Applies `.dark`, `data-accent`, and `data-layout` to `<html>`. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [dark, setDark] = useState(() => localStorage.getItem(THEME_KEY) === 'dark');
  const [accent, setAccent] = useState<Accent>(readStoredAccent);
  const [layout, setLayout] = useState<LayoutMode>(readStoredLayout);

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

  useEffect(() => {
    document.documentElement.setAttribute('data-layout', layout);
    localStorage.setItem(LAYOUT_KEY, layout);
  }, [layout]);

  const toggleDark = useCallback(() => setDark((value) => !value), []);
  const value = useMemo(
    () => ({ dark, setDark, toggleDark, accent, setAccent, layout, setLayout }),
    [dark, toggleDark, accent, layout],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
