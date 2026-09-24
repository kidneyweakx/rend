// React provider over the pure engine.
//
// Seeded synchronously from MMKV, like the theme — a device set to English must
// not see one frame of Chinese before the preference loads.

import { getLocales } from 'expo-localization';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { prefs, readString, writeString } from '../storage';
import { PREF_KEYS } from '../storage/keys';
import {
  LANGUAGES,
  isLanguageId,
  resolveSystemLanguage,
  translate,
  type LanguageId,
  type LanguageMeta,
  type TranslationKey,
  type TranslationValues,
} from './engine';

export type LanguagePreference = LanguageId | 'auto';

export type TFunction = (key: TranslationKey, values?: TranslationValues) => string;

interface I18nContextValue {
  /** The language actually in effect once `auto` has consulted the system. */
  language: LanguageId;
  preference: LanguagePreference;
  setPreference: (next: LanguagePreference) => void;
  t: TFunction;
  languages: Record<LanguageId, LanguageMeta>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readPreferenceSync(): LanguagePreference {
  const stored = readString(prefs, PREF_KEYS.language);
  return isLanguageId(stored) ? stored : 'auto';
}

function readSystemLanguage(): LanguageId {
  return resolveSystemLanguage(getLocales().map((locale) => locale.languageTag));
}

/**
 * The language in effect, outside React. For text drawn where no provider is
 * mounted — a local notification raised from a background wake. Same answer
 * the provider would give, from the same MMKV preference.
 */
export function readLanguageSync(): LanguageId {
  const preference = readPreferenceSync();
  return preference === 'auto' ? readSystemLanguage() : preference;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LanguagePreference>(readPreferenceSync);
  const [systemLanguage] = useState<LanguageId>(readSystemLanguage);

  const language: LanguageId = preference === 'auto' ? systemLanguage : preference;

  const setPreference = useCallback((next: LanguagePreference) => {
    setPreferenceState(next);
    writeString(prefs, PREF_KEYS.language, next === 'auto' ? null : next);
  }, []);

  const t = useCallback<TFunction>(
    (key, values) => translate(language, key, values),
    [language]
  );

  const value = useMemo<I18nContextValue>(
    () => ({ language, preference, setPreference, t, languages: LANGUAGES }),
    [language, preference, setPreference, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be called inside <I18nProvider>');
  return context;
}

/** The one you want 95% of the time. */
export function useT(): TFunction {
  return useI18n().t;
}

export { LANGUAGES, LANGUAGE_IDS, translate } from './engine';
export type { LanguageId, LanguageMeta, TranslationKey, TranslationValues } from './engine';
