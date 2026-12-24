import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { I18nContext } from '@/contexts/i18n-context';
import { DEFAULT_LOCALE, isLocale, translate, type Locale, type Translate } from '@/lib/i18n';

const STORAGE_KEY = 'armilore_locale';

function readStoredLocale(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  return isLocale(saved) ? saved : DEFAULT_LOCALE;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(readStoredLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem(STORAGE_KEY, locale);
  }, [locale]);

  const t = useCallback<Translate>((key, params) => translate(locale, key, params), [locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
