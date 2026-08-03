// The pure half of i18n — no React, so services and tests can translate too.
//
// Catalogs are flat, dotted-key JSON. Flat means `TranslationKey` is just
// `keyof typeof zhHant`: `t('feed.titel')` is a compile error, with no codegen
// step and no recursive type to maintain.
//
// zh-Hant is the source of truth. xrend is a Taiwanese app; English is the
// translation, not the other way round. Missing English keys fall back to
// zh-Hant with a dev warning rather than rendering the raw key.

import en from './locales/en.json';
import zhHant from './locales/zh-Hant.json';

export const LANGUAGE_IDS = ['zh-Hant', 'en'] as const;
export type LanguageId = (typeof LANGUAGE_IDS)[number];

export const PRIMARY_LANGUAGE: LanguageId = 'zh-Hant';

export type TranslationKey = keyof typeof zhHant;
export type TranslationValues = Record<string, string | number>;

export interface LanguageMeta {
  id: LanguageId;
  /** The language's own name — never translated. */
  nativeName: string;
}

export const LANGUAGES: Record<LanguageId, LanguageMeta> = {
  'zh-Hant': { id: 'zh-Hant', nativeName: '繁體中文' },
  en: { id: 'en', nativeName: 'English' },
};

const CATALOGS: Record<LanguageId, Record<string, string>> = {
  'zh-Hant': zhHant,
  en,
};

export function isLanguageId(value: unknown): value is LanguageId {
  return typeof value === 'string' && (LANGUAGE_IDS as readonly string[]).includes(value);
}

/** `{count}` → the matching value. Unmatched placeholders are left visible. */
function interpolate(template: string, values?: TranslationValues): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

export function translate(
  language: LanguageId,
  key: TranslationKey | string,
  values?: TranslationValues
): string {
  const template = CATALOGS[language][key] ?? CATALOGS[PRIMARY_LANGUAGE][key];

  if (template === undefined) {
    if (__DEV__) console.warn(`[i18n] missing key: ${key}`);
    return key;
  }

  return interpolate(template, values);
}

/** Maps a system locale like `zh-TW` / `en-GB` onto a catalog we actually have. */
export function resolveSystemLanguage(locales: readonly string[]): LanguageId {
  for (const locale of locales) {
    const lower = locale.toLowerCase();
    if (lower.startsWith('zh')) return 'zh-Hant';
    if (lower.startsWith('en')) return 'en';
  }
  return PRIMARY_LANGUAGE;
}
