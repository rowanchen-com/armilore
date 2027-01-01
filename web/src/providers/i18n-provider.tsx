import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';

import { I18nContext, LanguagePendingContext } from '@/hooks/use-i18n';
import { setRequestLocale } from '@/lib/api';
import { clearQueryCache } from '@/lib/query-cache';
import {
  DEFAULT_LOCALE,
  LANGUAGES,
  LOCALE_OPTIONS,
  browserLanguage,
  hasLocaleLoaded,
  loadLocale,
  matchLocale,
  translate,
  type LanguagePreference,
  type Translate,
} from '@/lib/i18n';

const STORAGE_KEY = 'armilore_locale';

function readPreference(): LanguagePreference {
  try {
    return matchLocale(localStorage.getItem(STORAGE_KEY)) ?? 'auto';
  } catch {
    return 'auto';
  }
}

function savePreference(preference: LanguagePreference) {
  try {
    if (preference === 'auto') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
    return true;
  } catch {
    // A browser that blocks storage can still use the selected language in this tab.
    return false;
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  // Capture the installer's default before this provider updates <html lang>.
  const [fallback] = useState(() => matchLocale(document.documentElement.lang) ?? DEFAULT_LOCALE);
  const choose = useCallback(
    (preference: LanguagePreference, persist = false) => ({
      preference,
      locale: preference === 'auto' ? browserLanguage(fallback) : preference,
      persist,
    }),
    [fallback],
  );
  const [requested, setRequested] = useState(() => choose(readPreference()));
  // Synchronously ready at t=0 for eagerly bundled locales (zh-CN, en) — zero startup wait!
  const [active, setActive] = useState<typeof requested | null>(() =>
    hasLocaleLoaded(requested.locale) ? requested : null,
  );
  const [failed, setFailed] = useState(false);

  const setLocale = useCallback(
    (preference: LanguagePreference) => {
      setFailed(false);
      const next = choose(preference, true);
      setRequested((previous) =>
        !failed && previous.preference === next.preference && previous.locale === next.locale
          ? previous
          : next,
      );
    },
    [choose, failed],
  );

  useEffect(() => {
    const followBrowser = () => {
      setRequested((prev) => (prev.preference === 'auto' ? choose('auto') : prev));
    };
    const followPreference = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      setRequested(choose(matchLocale(event.newValue) ?? 'auto'));
    };
    window.addEventListener('languagechange', followBrowser);
    window.addEventListener('storage', followPreference);
    return () => {
      window.removeEventListener('languagechange', followBrowser);
      window.removeEventListener('storage', followPreference);
    };
  }, [choose]);

  // Only a successfully loaded, still-current selection can persist or request a reload.
  useEffect(() => {
    if (requested === active) return;
    const activate = () => {
      // Reload only for an explicit settings change, never on startup or cross-tab sync.
      if (requested.persist && savePreference(requested.preference) && active) {
        clearQueryCache();
        window.location.reload();
      }
      if (active) startTransition(() => setActive(requested));
      else setActive(requested);
    };
    if (hasLocaleLoaded(requested.locale)) {
      activate();
      return;
    }
    let current = true;
    void loadLocale(requested.locale).then(
      () => {
        if (current) activate();
      },
      () => {
        if (!current) return;
        if (!active) {
          setFailed(true);
          return;
        }
        setRequested(active);
        toast.error(translate(active.locale, 'common.languageUnavailable'));
      },
    );
    return () => {
      current = false;
    };
  }, [requested, active]);

  // Session and branding requests can start while the first dictionary is loading.
  const locale = active?.locale ?? requested.locale;
  useLayoutEffect(() => {
    setRequestLocale(locale);
    document.documentElement.lang = locale;
  }, [locale]);

  const t = useMemo<Translate>(() => (key, params) => translate(locale, key, params), [locale]);
  const value = useMemo(
    () =>
      active && {
        locale: active.locale,
        preference: active.preference,
        setLocale,
        t,
      },
    [active, setLocale, t],
  );

  if (!value) {
    const { common } = LANGUAGES[requested.locale];
    return (
      <div
        lang={requested.locale}
        className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background p-5 text-center text-sm text-muted-foreground"
        role="status"
      >
        {failed ? (
          <>
            {common['common.languageUnavailable']}
            <div className="flex max-w-sm flex-wrap justify-center gap-2">
              {LOCALE_OPTIONS.filter((option) => option.value !== requested.locale).map(
                ({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    lang={value}
                    className="cursor-pointer rounded-md border bg-card px-3 py-2 text-foreground hover:bg-accent"
                    onClick={() => setLocale(value)}
                  >
                    {label}
                  </button>
                ),
              )}
            </div>
            <button
              type="button"
              className="cursor-pointer text-primary underline"
              onClick={() => location.reload()}
            >
              {common['common.refresh']}
            </button>
          </>
        ) : (
          common['common.loading']
        )}
      </div>
    );
  }
  return (
    <I18nContext.Provider value={value}>
      <LanguagePendingContext.Provider value={requested !== active}>
        {children}
      </LanguagePendingContext.Provider>
    </I18nContext.Provider>
  );
}
