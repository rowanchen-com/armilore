import { useEffect, useState } from 'react';
const fonts = [
  "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
  "'JetBrains Mono', monospace",
  'Consolas, monospace',
  'Menlo, monospace',
  'monospace',
];
const palettes = {
  Carbon: { background: '#101114', foreground: '#eceef2', cursor: '#3b82f6' },
  Ocean: { background: '#0f1b30', foreground: '#d5e6fc', cursor: '#38bdf8' },
  Paper: {
    background: '#fafafa',
    foreground: '#18181b',
    cursor: '#2563eb',
    selectionBackground: '#b9d1ff',
    black: '#222222',
    white: '#505050',
    brightWhite: '#434343',
    yellow: '#966400',
    green: '#14784e',
    cyan: '#08708a',
  },
};
export const options = {
  fontSize: Array.from({ length: 10 }, (_, i) => i + 11),
  fontFamily: fonts,
  lineHeight: [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2],
  cursorStyle: ['block', 'bar', 'underline'] as const,
  cursorBlink: [true, false],
  scrollback: [0, 500, 1000, 2000, 5000, 10000, 20000],
  theme: Object.keys(palettes),
};
const defaults = {
  fontSize: 13,
  fontFamily: fonts[0],
  lineHeight: 1,
  cursorStyle: 'block' as (typeof options.cursorStyle)[number],
  cursorBlink: true,
  scrollback: 1000,
  theme: 'Carbon' as keyof typeof palettes,
};
export type Preferences = typeof defaults;
const key = 'armilore_term_appearance';
function read() {
  const value = { ...defaults };
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '{}');
    raw.fontSize ??= Number(localStorage.getItem('armilore_term_font_size'));
    for (const k of Object.keys(value) as (keyof Preferences)[]) {
      if ((options[k] as readonly unknown[]).includes(raw[k]))
        Object.assign(value, { [k]: raw[k] });
    }
  } catch {
    /* Fall back to safe defaults for invalid preferences. */
  }
  return value;
}
export function useTerminalPreferences() {
  const [prefs, setPrefs] = useState(read);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
    } catch {
      /* optional */
    }
  }, [prefs]);
  return [prefs, setPrefs] as const;
}
export function terminalOptions(prefs: Preferences, dark: boolean) {
  const theme = palettes[prefs.theme];
  return {
    ...prefs,
    theme: prefs.theme === 'Carbon' && !dark ? { ...theme, cursor: '#2563eb' } : theme,
  };
}
