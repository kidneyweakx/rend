import { describe, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LANGUAGES,
  LANGUAGE_IDS,
  PRIMARY_LANGUAGE,
  isLanguageId,
  resolveSystemLanguage,
  translate,
} from '../libs/i18n/engine';

const LOCALES_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), '../libs/i18n/locales');
const localeFiles = readdirSync(LOCALES_DIRECTORY)
  .filter((fileName) => fileName.endsWith('.json'))
  .sort();

function readCatalog(fileName: string): Record<string, string> {
  return JSON.parse(readFileSync(join(LOCALES_DIRECTORY, fileName), 'utf8')) as Record<
    string,
    string
  >;
}

function placeholderMap(catalog: Record<string, string>): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [
      key,
      [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? '').sort(),
    ]),
  );
}

function withDevMode<T>(enabled: boolean, run: () => T): T {
  const hadDevFlag = Object.prototype.hasOwnProperty.call(globalThis, '__DEV__');
  const previousDevFlag = Reflect.get(globalThis, '__DEV__');
  Reflect.set(globalThis, '__DEV__', enabled);
  try {
    return run();
  } finally {
    if (hadDevFlag) Reflect.set(globalThis, '__DEV__', previousDevFlag);
    else Reflect.deleteProperty(globalThis, '__DEV__');
  }
}

describe('locale catalogs', () => {
  const primaryCatalog = readCatalog(`${PRIMARY_LANGUAGE}.json`);
  const primaryKeys = Object.keys(primaryCatalog).sort();

  test('discovers exactly the locale files registered by the engine', () => {
    const localeIds = localeFiles.map((fileName) => fileName.replace(/\.json$/, ''));
    expect(localeIds).toEqual([...LANGUAGE_IDS].sort());
  });

  for (const fileName of localeFiles) {
    const localeId = fileName.replace(/\.json$/, '');
    const catalog = readCatalog(fileName);

    test(`${localeId} has no missing or extra translation keys`, () => {
      expect(Object.keys(catalog).sort()).toEqual(primaryKeys);
    });

    test(`${localeId} contains only string translations`, () => {
      expect(Object.values(catalog).every((value) => typeof value === 'string')).toBe(true);
    });

    test(`${localeId} preserves the source locale's interpolation placeholders`, () => {
      expect(placeholderMap(catalog)).toEqual(placeholderMap(primaryCatalog));
    });
  }
});

describe('language metadata and validation', () => {
  test('exposes metadata for every supported language', () => {
    expect(Object.keys(LANGUAGES).sort()).toEqual([...LANGUAGE_IDS].sort());
    for (const language of LANGUAGE_IDS) {
      expect(LANGUAGES[language].id).toBe(language);
      expect(LANGUAGES[language].nativeName.length).toBeGreaterThan(0);
    }
  });

  test('accepts only exact supported language ids', () => {
    expect(isLanguageId('zh-Hant')).toBe(true);
    expect(isLanguageId('en')).toBe(true);
    expect(isLanguageId('EN')).toBe(false);
    expect(isLanguageId('auto')).toBe(false);
    expect(isLanguageId(null)).toBe(false);
  });
});

describe('resolveSystemLanguage', () => {
  test('maps Chinese and English regional variants case-insensitively', () => {
    expect(resolveSystemLanguage(['ZH-tw'])).toBe('zh-Hant');
    expect(resolveSystemLanguage(['en-GB'])).toBe('en');
  });

  test('uses the first supported locale in preference order', () => {
    expect(resolveSystemLanguage(['fr-FR', 'en-US', 'zh-TW'])).toBe('en');
  });

  test('falls back to the primary language for unknown or empty locale lists', () => {
    expect(resolveSystemLanguage(['fr-FR', 'ja-JP'])).toBe(PRIMARY_LANGUAGE);
    expect(resolveSystemLanguage([])).toBe(PRIMARY_LANGUAGE);
  });
});

describe('translate', () => {
  test('returns text from the selected catalog', () => {
    expect(translate('zh-Hant', 'common.cancel')).toBe('取消');
    expect(translate('en', 'common.cancel')).toBe('Cancel');
  });

  test('interpolates string and numeric values, including zero', () => {
    expect(translate('en', 'feed.error.body', { reason: 'Offline' })).toBe('Offline');
    expect(translate('en', 'compose.remaining', { count: 0 })).toBe('0 characters left');
  });

  test('leaves placeholders visible when values or individual params are missing', () => {
    expect(translate('en', 'compose.remaining')).toBe('{count} characters left');
    expect(translate('en', 'compose.remaining', { unused: 5 })).toBe('{count} characters left');
  });

  test('handles different counts through interpolation when no plural forms are defined', () => {
    expect(translate('en', 'post.minutesAgo', { count: 1 })).toBe('1m ago');
    expect(translate('en', 'post.minutesAgo', { count: 2 })).toBe('2m ago');
  });

  test('returns an unknown key and warns in development', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = withDevMode(true, () => translate('en', 'missing.test.key'));
      expect(result).toBe('missing.test.key');
      expect(warn).toHaveBeenCalledWith('[i18n] missing key: missing.test.key');
    } finally {
      warn.mockRestore();
    }
  });
});
