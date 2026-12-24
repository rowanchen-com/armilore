import { createContext } from 'react';

/** Accent presets; each maps to a `[data-accent]` block in `styles/globals.css`. */
export const ACCENTS = ['cobalt', 'indigo', 'emerald', 'amber', 'rose'] as const;
export type Accent = (typeof ACCENTS)[number];
export const DEFAULT_ACCENT: Accent = 'cobalt';

export interface ThemeContextValue {
  dark: boolean;
  setDark: (dark: boolean) => void;
  toggleDark: () => void;
  accent: Accent;
  setAccent: (accent: Accent) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);
