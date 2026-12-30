import { AppWindow, SidebarSimple } from '@phosphor-icons/react';

export const LAYOUTS = [
  { id: 'inset', labelKey: 'set.layoutInset', icon: SidebarSimple },
  { id: 'top', labelKey: 'set.layoutTop', icon: AppWindow },
] as const;
export type LayoutMode = (typeof LAYOUTS)[number]['id'];

export const ACCENTS = [
  { id: 'ink', labelKey: 'set.accentInk' },
  { id: 'cobalt', labelKey: 'set.accentCobalt' },
  { id: 'gold', labelKey: 'set.accentGold' },
  { id: 'indigo', labelKey: 'set.accentIndigo' },
  { id: 'emerald', labelKey: 'set.accentEmerald' },
  { id: 'rose', labelKey: 'set.accentRose' },
] as const;
export type Accent = (typeof ACCENTS)[number]['id'];
