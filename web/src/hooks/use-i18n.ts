import { createContext, useContext } from 'react';

import type { LanguagePreference, Locale, Translate } from '@/lib/i18n';

interface I18nContextValue {
  locale: Locale;
  preference: LanguagePreference;
  setLocale: (preference: LanguagePreference) => void;
  t: Translate;
}

export const I18nContext = createContext<I18nContextValue | null>(null);
// Only the language picker needs a pending indicator while the current page stays mounted.
export const LanguagePendingContext = createContext(false);

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used inside I18nProvider');
  return context;
}
