import { createContext } from 'react';

/** Selectable accent presets; default is Armilore Obsidian Ink (high-contrast monochrome). */
export const ACCENTS = ['ink', 'cobalt', 'gold', 'indigo', 'emerald', 'rose'] as const;
export type Accent = (typeof ACCENTS)[number];
export const DEFAULT_ACCENT: Accent = 'ink';

/** Selectable workspace shell architectures: macOS Inset Canvas or Dual Top Horizon. */
export const LAYOUTS = ['inset', 'top'] as const;
export type LayoutMode = (typeof LAYOUTS)[number];
export const DEFAULT_LAYOUT: LayoutMode = 'inset';

export interface ThemeContextValue {
  dark: boolean;
  setDark: (dark: boolean) => void;
  toggleDark: () => void;
  accent: Accent;
  setAccent: (accent: Accent) => void;
  layout: LayoutMode;
  setLayout: (layout: LayoutMode) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);
