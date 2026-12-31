import zhCNBundle from '@/locales/zh-CN';
import enBundle from '@/locales/en';
import zhCN from '@/locales/zh-CN/common';
import zhTW from '@/locales/zh-TW/common';
import en from '@/locales/en/common';
import ja from '@/locales/ja/common';
import ko from '@/locales/ko/common';
import de from '@/locales/de/common';
import fr from '@/locales/fr/common';
import ru from '@/locales/ru/common';
import vi from '@/locales/vi/common';

// Bundle the two core languages (zh-CN and en) eagerly so startup has zero blocking
// locale round-trip and Chinese <-> English switching is instant (0ms).
export const LANGUAGES = {
  'zh-CN': { common: zhCN, load: () => Promise.resolve({ default: zhCNBundle }) },
  'zh-TW': { common: zhTW, load: () => import('@/locales/zh-TW') },
  en: { common: en, load: () => Promise.resolve({ default: enBundle }) },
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
export type MessageKey = keyof typeof zhCNBundle;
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

const messages = new Map<Locale, Record<MessageKey, string>>([
  ['zh-CN', zhCNBundle],
  ['en', enBundle],
]);
const localeLoads = new Map<Locale, Promise<void>>();

export function hasLocaleLoaded(locale: Locale): boolean {
  return messages.has(locale);
}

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

/** Warm all remaining dictionaries in parallel when opening the language menu. */
export function preloadAllLocales() {
  for (const code of Object.keys(LANGUAGES) as Locale[]) {
    preloadLocale(code);
  }
}

export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const template = messages.get(locale)?.[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}
