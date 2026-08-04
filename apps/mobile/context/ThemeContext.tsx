// The single source of truth for colour. Nothing else in the app is allowed to
// hold a hex literal (rule 4) — every screen reads `useTheme()` so that changing
// theme, mode, accent or contrast repaints the whole app.
//
// Seeded synchronously from MMKV: the first frame is already in the right theme,
// so there is no flash of the wrong palette on launch.

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { adjustSaturation, isValidHex, mix, withAlpha } from '../constants/color';
import { prefs, readBoolean, readString, writeString } from '../libs/storage';
import { PREF_KEYS } from '../libs/storage/keys';

export const THEME_IDS = ['milk', 'cloud', 'matcha', 'taro'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export type ThemeMode = 'light' | 'dark' | 'auto';
export type TintIntensity = 'subtle' | 'balanced' | 'vivid';

export interface ThemePalette {
  accent: string;
  accentSoft: string;
  accentStrong: string;
  background: { primary: string; secondary: string; tertiary: string };
  text: { primary: string; secondary: string; tertiary: string };
  glassBorder: string;
  status: { error: string; warning: string; success: string; info: string };
}

interface ThemeSpec {
  id: ThemeId;
  /** Shown in the picker via i18n key `settings.theme.<id>` — no label here. */
  accent: string;
  light: Omit<ThemePalette, 'accent' | 'accentSoft' | 'accentStrong' | 'status'>;
  dark: Omit<ThemePalette, 'accent' | 'accentSoft' | 'accentStrong' | 'status'>;
}

// Brand source colours. These are the one place hex literals are allowed.
export const THEMES: Record<ThemeId, ThemeSpec> = {
  milk: {
    id: 'milk',
    accent: '#C89F7B',
    light: {
      background: { primary: '#FBF6F0', secondary: '#FFFFFF', tertiary: '#F2E9DF' },
      text: { primary: '#3A2E26', secondary: '#6E5F53', tertiary: '#9C8D80' },
      glassBorder: 'rgba(58, 46, 38, 0.10)',
    },
    dark: {
      background: { primary: '#17120E', secondary: '#211A15', tertiary: '#2C231C' },
      text: { primary: '#F5EDE4', secondary: '#C3B4A6', tertiary: '#8C7F73' },
      glassBorder: 'rgba(245, 237, 228, 0.10)',
    },
  },
  cloud: {
    id: 'cloud',
    accent: '#8FB3D9',
    light: {
      background: { primary: '#F5F8FC', secondary: '#FFFFFF', tertiary: '#E7EFF8' },
      text: { primary: '#23303D', secondary: '#586A7A', tertiary: '#8A99A6' },
      glassBorder: 'rgba(35, 48, 61, 0.10)',
    },
    dark: {
      background: { primary: '#0E1319', secondary: '#161D25', tertiary: '#1F2831' },
      text: { primary: '#E8F0F8', secondary: '#A8B8C6', tertiary: '#76848F' },
      glassBorder: 'rgba(232, 240, 248, 0.10)',
    },
  },
  matcha: {
    id: 'matcha',
    accent: '#9BB98A',
    light: {
      background: { primary: '#F5F9F1', secondary: '#FFFFFF', tertiary: '#E7F0DF' },
      text: { primary: '#2A3324', secondary: '#5C6B52', tertiary: '#8D9985' },
      glassBorder: 'rgba(42, 51, 36, 0.10)',
    },
    dark: {
      background: { primary: '#101410', secondary: '#181E17', tertiary: '#212A1F' },
      text: { primary: '#EAF2E5', secondary: '#B0BFA8', tertiary: '#7C8A75' },
      glassBorder: 'rgba(234, 242, 229, 0.10)',
    },
  },
  taro: {
    id: 'taro',
    accent: '#B39BD0',
    light: {
      background: { primary: '#F8F5FC', secondary: '#FFFFFF', tertiary: '#EDE5F6' },
      text: { primary: '#322A3D', secondary: '#63586F', tertiary: '#948AA0' },
      glassBorder: 'rgba(50, 42, 61, 0.10)',
    },
    dark: {
      background: { primary: '#14101A', secondary: '#1C1723', tertiary: '#26202F' },
      text: { primary: '#F0E9F7', secondary: '#BCB0C9', tertiary: '#877C93' },
      glassBorder: 'rgba(240, 233, 247, 0.10)',
    },
  },
};

/**
 * 暴力模式's palette. Deliberately outside `THEMES` so it cannot be picked.
 *
 * Red, and warm enough to be unmistakable next to the other four — the whole
 * job of this palette is to make it impossible to forget that the feed on
 * screen skipped the cooler. Both light and dark are real, same as every other
 * theme (rule 5): somebody reading uncooled posts at night should not be handed
 * a white screen as a side effect.
 */
const VIOLENT_SPEC: Omit<ThemeSpec, 'id'> = {
  accent: '#C2453C',
  light: {
    background: { primary: '#FDF1EF', secondary: '#FFF8F7', tertiary: '#F8DDD9' },
    text: { primary: '#3D1A16', secondary: '#71352E', tertiary: '#A0655D' },
    glassBorder: 'rgba(61, 26, 22, 0.14)',
  },
  dark: {
    background: { primary: '#1A0D0B', secondary: '#251310', tertiary: '#321B17' },
    text: { primary: '#FBE8E5', secondary: '#D2A9A3', tertiary: '#9C7570' },
    glassBorder: 'rgba(251, 232, 229, 0.14)',
  },
};

// Status colours are muted versions of the usual ones — a red error banner in a
// calm-down app should not look like a fire alarm.
const STATUS_LIGHT = {
  error: '#C4736A',
  warning: '#C79A57',
  success: '#7FA37C',
  info: '#7593B5',
};
const STATUS_DARK = {
  error: '#E09B92',
  warning: '#E0BE85',
  success: '#A6C7A3',
  info: '#9FBAD8',
};

const TINT_FACTOR: Record<TintIntensity, number> = {
  subtle: 0.7,
  balanced: 1,
  vivid: 1.3,
};

/**
 * Swatches for the accent picker. Every one is muted enough to belong in this
 * app, and several are pale on purpose — `readableTextOn()` has to keep button
 * labels legible on them, and a picker that only offers safe dark colours would
 * never exercise that.
 */
export const ACCENT_PRESETS = [
  '#C89F7B',
  '#D4A59A',
  '#E0B589',
  '#EFD9A6',
  '#9BB98A',
  '#A8C6A1',
  '#8FB3D9',
  '#A3C4D9',
  '#B39BD0',
  '#C7ABDD',
  '#D99B9B',
  '#8C8C8C',
] as const;

const MAX_RECENT_ACCENTS = 6;

function readRecentAccents(): string[] {
  const raw = readString(prefs, PREF_KEYS.recentAccents);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === 'string' && isValidHex(value))
      .map((value) => value.toUpperCase())
      .slice(0, MAX_RECENT_ACCENTS);
  } catch {
    return [];
  }
}

function isThemeId(value: string | null): value is ThemeId {
  return value !== null && (THEME_IDS as readonly string[]).includes(value);
}

function isThemeMode(value: string | null): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'auto';
}

function isTintIntensity(value: string | null): value is TintIntensity {
  return value === 'subtle' || value === 'balanced' || value === 'vivid';
}

interface ResolveInput {
  themeId: ThemeId;
  isDark: boolean;
  customAccent: string | null;
  tintIntensity: TintIntensity;
  increaseContrast: boolean;
  /** 暴力模式 — overrides both the theme and any custom accent. */
  violent?: boolean;
}

/**
 * Derive the full palette. Exported for the theme tests — the contrast
 * guarantees below are the kind of thing that silently regresses.
 */
export function resolvePalette({
  themeId,
  isDark,
  customAccent,
  tintIntensity,
  increaseContrast,
  violent = false,
}: ResolveInput): ThemePalette {
  const spec = violent ? VIOLENT_SPEC : THEMES[themeId];
  const base = isDark ? spec.dark : spec.light;
  // A custom accent is overridden while 暴力模式 is on. The red is not a
  // decoration someone can tune away — it is the only thing on screen saying
  // that these posts skipped the cooler.
  const source =
    !violent && customAccent && isValidHex(customAccent) ? customAccent : spec.accent;
  const accent = adjustSaturation(source, TINT_FACTOR[tintIntensity]);

  const surface = base.background.primary;
  const text = increaseContrast
    ? {
        primary: base.text.primary,
        // Pull the dimmer tiers back towards the primary colour rather than
        // inventing new ones, so contrast rises without changing hue.
        secondary: mix(base.text.secondary, base.text.primary, 0.45),
        tertiary: mix(base.text.tertiary, base.text.primary, 0.45),
      }
    : base.text;

  return {
    accent,
    accentSoft: mix(accent, surface, isDark ? 0.72 : 0.78),
    accentStrong: mix(accent, isDark ? '#FFFFFF' : '#000000', 0.18),
    background: base.background,
    text,
    glassBorder: increaseContrast
      ? withAlpha(base.text.primary, isDark ? 0.24 : 0.2)
      : base.glassBorder,
    status: isDark ? STATUS_DARK : STATUS_LIGHT,
  };
}

interface ThemeContextValue {
  theme: ThemePalette;
  themeId: ThemeId;
  themeMode: ThemeMode;
  /** The mode actually in effect once `auto` has consulted the system. */
  isDark: boolean;
  tintIntensity: TintIntensity;
  increaseContrast: boolean;
  customAccent: string | null;
  /** Most-recent-first, capped at six. Empty until someone picks a custom colour. */
  recentAccents: string[];
  /**
   * 暴力模式 — the app is red and the feed carries uncooled imports.
   *
   * Mirrored from the server, which is what actually decides what gets served.
   * Setting it here only repaints; `setViolentModeOnServer` is the real switch.
   */
  violentMode: boolean;
  setViolentMode: (enabled: boolean) => void;
  setTheme: (id: ThemeId) => void;
  setThemeMode: (mode: ThemeMode) => void;
  setCustomAccent: (hex: string | null) => void;
  setTintIntensity: (intensity: TintIntensity) => void;
  setIncreaseContrast: (enabled: boolean) => void;
  themes: typeof THEMES;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();

  // Seeded straight from MMKV — synchronous, so frame 1 is already correct.
  const [themeId, setThemeIdState] = useState<ThemeId>(() => {
    const stored = readString(prefs, PREF_KEYS.themeId);
    return isThemeId(stored) ? stored : 'milk';
  });
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => {
    const stored = readString(prefs, PREF_KEYS.themeMode);
    return isThemeMode(stored) ? stored : 'auto';
  });
  const [tintIntensity, setTintIntensityState] = useState<TintIntensity>(() => {
    const stored = readString(prefs, PREF_KEYS.tintIntensity);
    return isTintIntensity(stored) ? stored : 'balanced';
  });
  const [customAccent, setCustomAccentState] = useState<string | null>(() => {
    const stored = readString(prefs, PREF_KEYS.customAccent);
    return stored && isValidHex(stored) ? stored : null;
  });
  const [increaseContrast, setIncreaseContrastState] = useState<boolean>(() =>
    readBoolean(prefs, PREF_KEYS.increaseContrast, false)
  );
  const [recentAccents, setRecentAccents] = useState<string[]>(readRecentAccents);
  // Read from MMKV like everything else here, so an app launched in 暴力模式 is
  // red on frame 1 rather than repainting once a request comes back.
  const [violentMode, setViolentModeState] = useState<boolean>(() =>
    readBoolean(prefs, PREF_KEYS.violentMode, false)
  );

  const isDark = themeMode === 'auto' ? systemScheme === 'dark' : themeMode === 'dark';

  const setTheme = useCallback((id: ThemeId) => {
    setThemeIdState(id);
    writeString(prefs, PREF_KEYS.themeId, id);
  }, []);

  const setThemeMode = useCallback((mode: ThemeMode) => {
    setThemeModeState(mode);
    writeString(prefs, PREF_KEYS.themeMode, mode);
  }, []);

  const setCustomAccent = useCallback((hex: string | null) => {
    const next = hex && isValidHex(hex) ? hex.toUpperCase() : null;
    setCustomAccentState(next);
    writeString(prefs, PREF_KEYS.customAccent, next);

    // Clearing the override is not a colour choice, so it does not join the
    // recents — otherwise "reset" would keep re-adding whatever was last picked.
    if (!next) return;
    setRecentAccents((current) => {
      const merged = [next, ...current.filter((hex) => hex !== next)].slice(
        0,
        MAX_RECENT_ACCENTS
      );
      writeString(prefs, PREF_KEYS.recentAccents, JSON.stringify(merged));
      return merged;
    });
  }, []);

  const setTintIntensity = useCallback((intensity: TintIntensity) => {
    setTintIntensityState(intensity);
    writeString(prefs, PREF_KEYS.tintIntensity, intensity);
  }, []);

  const setIncreaseContrast = useCallback((enabled: boolean) => {
    setIncreaseContrastState(enabled);
    prefs.set(PREF_KEYS.increaseContrast, enabled);
  }, []);

  const setViolentMode = useCallback((enabled: boolean) => {
    setViolentModeState(enabled);
    prefs.set(PREF_KEYS.violentMode, enabled);
  }, []);

  const theme = useMemo(
    () =>
      resolvePalette({
        themeId,
        isDark,
        customAccent,
        tintIntensity,
        increaseContrast,
        violent: violentMode,
      }),
    [themeId, isDark, customAccent, tintIntensity, increaseContrast, violentMode]
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      themeId,
      themeMode,
      isDark,
      tintIntensity,
      increaseContrast,
      customAccent,
      recentAccents,
      violentMode,
      setViolentMode,
      setTheme,
      setThemeMode,
      setCustomAccent,
      setTintIntensity,
      setIncreaseContrast,
      themes: THEMES,
    }),
    [
      theme,
      themeId,
      themeMode,
      isDark,
      tintIntensity,
      increaseContrast,
      customAccent,
      recentAccents,
      violentMode,
      setViolentMode,
      setTheme,
      setThemeMode,
      setCustomAccent,
      setTintIntensity,
      setIncreaseContrast,
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be called inside <ThemeProvider>');
  return context;
}
