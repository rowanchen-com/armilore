import { createContext, useContext } from 'react';

import type { Accent } from '@/config/appearance';

export type ThemeMode = 'light' | 'dark' | 'system';
interface ThemeContextValue {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  dark: boolean;
  setDark: (dark: boolean) => void;
  toggleDark: () => void;
  accent: Accent;
  setAccent: (accent: Accent) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider');
  return context;
}
