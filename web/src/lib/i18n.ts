import type source from '@/locales/zh-CN';
import zhCN from '@/locales/zh-CN/common';
import zhTW from '@/locales/zh-TW/common';
import en from '@/locales/en/common';
import ja from '@/locales/ja/common';
import ko from '@/locales/ko/common';
import de from '@/locales/de/common';
import fr from '@/locales/fr/common';
import ru from '@/locales/ru/common';
import vi from '@/locales/vi/common';

// Only native names and the small common namespace are needed before startup.
export const LANGUAGES = {
  'zh-CN': { common: zhCN, load: () => import('@/locales/zh-CN') },
  'zh-TW': { common: zhTW, load: () => import('@/locales/zh-TW') },
  en: { common: en, load: () => import('@/locales/en') },
  ja: { common: ja, load: () => import('@/locales/ja') },
  ko: { common: ko, load: () => import('@/locales/ko') },
  de: { common: de, load: () => import('@/locales/de') },
  fr: { common: fr, load: () => import('@/locales/fr') },
  ru: { common: ru, load: () => import('@/locales/ru') },
  vi: { common: vi, load: () => import('@/locales/vi') },
};

export type Locale = keyof typeof LANGUAGES;
export type LanguagePreference = Locale | 'auto';
export const DEFAULT_LOCALE: Locale = 'zh-CN';
export type MessageKey = keyof typeof source;
type MessageParams = Record<string, string | number>;
export type Translate = (key: MessageKey, params?: MessageParams) => string;

export const LOCALE_OPTIONS = (Object.keys(LANGUAGES) as Locale[]).map((value) => ({
  value,
  label: LANGUAGES[value].common['common.localeName'],
}));

function isLocale(value: string): value is Locale {
  return Object.hasOwn(LANGUAGES, value);
}

/** Browser preferences and CLI defaults may include script, country and encoding. */
export function matchLocale(code: string | null): Locale | undefined {
  if (!code) return;
  const tag = code.trim().toLowerCase().split(/[.@]/)[0].replaceAll('_', '-');
  const [base, scriptOrRegion] = tag.split('-');
  if (base === 'zh') return ['tw', 'hk', 'mo', 'hant'].includes(scriptOrRegion) ? 'zh-TW' : 'zh-CN';
  if (isLocale(base)) return base;
}

export function browserLanguage(fallback: Locale): Locale {
  for (const code of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const language = matchLocale(code);
    if (language) return language;
  }
  return fallback;
}

const messages = new Map<Locale, Record<MessageKey, string>>();
const localeLoads = new Map<Locale, Promise<void>>();

export async function loadLocale(locale: Locale) {
  if (messages.has(locale)) return;
  const existing = localeLoads.get(locale);
  if (existing) return existing;

  const load = LANGUAGES[locale]
    .load()
    .then((bundle) => {
      messages.set(locale, bundle.default);
    })
    .finally(() => {
      localeLoads.delete(locale);
    });
  localeLoads.set(locale, load);
  return load;
}

/** Start loading a language before the user commits to it in the menu. */
export function preloadLocale(locale: Locale) {
  if (messages.has(locale)) return;
  void loadLocale(locale).catch(() => undefined);
}

export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const template = messages.get(locale)?.[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}
