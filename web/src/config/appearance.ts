export const ACCENTS = [
  { id: 'ink', labelKey: 'set.accentInk' },
  { id: 'cobalt', labelKey: 'set.accentCobalt' },
  { id: 'gold', labelKey: 'set.accentGold' },
  { id: 'indigo', labelKey: 'set.accentIndigo' },
  { id: 'emerald', labelKey: 'set.accentEmerald' },
  { id: 'rose', labelKey: 'set.accentRose' },
] as const;
export type Accent = (typeof ACCENTS)[number]['id'];
