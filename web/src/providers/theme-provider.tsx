import { useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';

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
  const [dark, setDark] = useState(() => localStorage.getItem(THEME_KEY) === 'dark');
  const [accent, setAccent] = useState<Accent>(() => readPreference(ACCENT_KEY, ACCENTS, 'ink'));
  const [layout, setLayout] = useState<LayoutMode>(() =>
    readPreference(LAYOUT_KEY, LAYOUTS, 'inset'),
  );

  useLayoutEffect(() => {
    const root = document.documentElement;
    const changed = root.classList.contains('dark') !== dark;
    if (changed) root.dataset.themeChanging = '';
    root.classList.toggle('dark', dark);
    root.style.removeProperty('color-scheme');
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
    if (!changed) return;

    // Let a complete frame paint in the new palette before enabling transitions.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        delete root.dataset.themeChanging;
      });
    });
    return () => {
      cancelAnimationFrame(frame);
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

  const toggleDark = useCallback(() => setDark((value) => !value), []);
  const value = useMemo(
    () => ({ dark, setDark, toggleDark, accent, setAccent, layout, setLayout }),
    [dark, toggleDark, accent, layout],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
