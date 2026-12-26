import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';

import { I18nContext } from '@/contexts/i18n-context';
import { setRequestLocale } from '@/lib/api';
import { DEFAULT_LOCALE, isLocale, translate, type Locale, type Translate } from '@/lib/i18n';

const STORAGE_KEY = 'armilore_locale';

function readStoredLocale(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (isLocale(saved)) return saved;
  for (const code of navigator.languages || [navigator.language]) {
    const base = code.toLowerCase().split('-')[0];
    if (base === 'zh') return /-(tw|hk|mo|hant)\b/i.test(code) ? 'zh-TW' : 'zh-CN';
    if (isLocale(base)) return base;
  }
  return DEFAULT_LOCALE;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(readStoredLocale);

  // A layout effect runs before any passive effect, so even the first request (the session
  // check in AuthProvider) carries the right `Accept-Language`.
  useLayoutEffect(() => {
    setRequestLocale(locale);
  }, [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem(STORAGE_KEY, locale);
  }, [locale]);

  const t = useCallback<Translate>((key, params) => translate(locale, key, params), [locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
