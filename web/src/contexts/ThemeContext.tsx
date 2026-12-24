import React, { createContext, useContext, useEffect, useState } from 'react';
import { type Locale, translate } from '@/lib/i18n';

export type AccentTheme = 'cobalt' | 'indigo' | 'emerald' | 'amber' | 'rose';
export type ViewportTier = 'mobile' | 'standard' | 'wide' | 'uhd';

function computeTier(w: number): ViewportTier {
  if (w < 640) return 'mobile';
  if (w < 2200) return 'standard';
  if (w < 3200) return 'wide';
  return 'uhd';
}

interface ThemeContextValue {
  dark: boolean;
  setDark: (v: boolean) => void;
  toggleDark: () => void;
  accent: AccentTheme;
  setAccent: (a: AccentTheme) => void;
  locale: Locale;
  setLocale: (l: Locale) => void;
  collapsed: boolean;
  setCollapsed: (v: boolean) => void;
  toggleCollapsed: () => void;
  tier: ViewportTier;
  t: (key: string) => string;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [dark, setDarkState] = useState<boolean>(() => {
    const saved = localStorage.getItem('armilore_theme');
    return saved === 'dark';
  });

  const [accent, setAccentState] = useState<AccentTheme>(() => {
    const saved = localStorage.getItem('armilore_accent') as AccentTheme | null;
    return saved && ['cobalt', 'indigo', 'emerald', 'amber', 'rose'].includes(saved)
      ? saved
      : 'cobalt';
  });

  const [locale, setLocaleState] = useState<Locale>(() => {
    const saved = localStorage.getItem('armilore_locale') as Locale | null;
    return saved && ['zh-CN', 'zh-TW', 'en'].includes(saved) ? saved : 'zh-CN';
  });

  const [collapsed, setCollapsedState] = useState<boolean>(() => {
    return localStorage.getItem('armilore_sidebar_collapsed') === 'true';
  });

  const [tier, setTier] = useState<ViewportTier>(() => computeTier(window.innerWidth));

  useEffect(() => {
    const onResize = () => setTier(computeTier(window.innerWidth));
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', dark);
    localStorage.setItem('armilore_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    const root = document.documentElement;
    if (accent === 'cobalt') {
      root.removeAttribute('data-accent');
    } else {
      root.setAttribute('data-accent', accent);
    }
    localStorage.setItem('armilore_accent', accent);
  }, [accent]);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem('armilore_locale', locale);
  }, [locale]);

  useEffect(() => {
    localStorage.setItem('armilore_sidebar_collapsed', collapsed ? 'true' : 'false');
  }, [collapsed]);

  const setDark = (v: boolean) => setDarkState(v);
  const toggleDark = () => setDarkState((d) => !d);
  const setAccent = (a: AccentTheme) => setAccentState(a);
  const setLocale = (l: Locale) => setLocaleState(l);
  const setCollapsed = (v: boolean) => setCollapsedState(v);
  const toggleCollapsed = () => setCollapsedState((c) => !c);
  const t = (key: string) => translate(locale, key);

  return (
    <ThemeContext.Provider
      value={{
        dark,
        setDark,
        toggleDark,
        accent,
        setAccent,
        locale,
        setLocale,
        collapsed,
        setCollapsed,
        toggleCollapsed,
        tier,
        t,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
