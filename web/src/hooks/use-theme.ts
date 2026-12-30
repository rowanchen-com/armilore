import { createContext, useContext } from 'react';

import type { Accent, LayoutMode } from '@/config/appearance';

interface ThemeContextValue {
  dark: boolean;
  setDark: (dark: boolean) => void;
  toggleDark: () => void;
  accent: Accent;
  setAccent: (accent: Accent) => void;
  layout: LayoutMode;
  setLayout: (layout: LayoutMode) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider');
  return context;
}
