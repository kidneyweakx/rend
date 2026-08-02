import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Segmented,
  SettingsRow,
  SettingsSection,
  SettingsToggle,
} from '../../components/settings/SettingsPrimitives';
import { ThemedButton, ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import {
  THEME_IDS,
  useTheme,
  type ThemeId,
  type ThemeMode,
  type TintIntensity,
} from '../../context/ThemeContext';
import { ensureSession, readSessionSync } from '../../libs/api/session';
import { clearFeedCache } from '../../libs/feed/feed-cache';
import { useI18n, useT, type LanguageId } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';
import { clearCache } from '../../libs/storage';

const MODES: ThemeMode[] = ['light', 'dark', 'auto'];
const TINTS: TintIntensity[] = ['subtle', 'balanced', 'vivid'];
const LANGUAGES: (LanguageId | 'auto')[] = ['auto', 'zh-Hant', 'en'];

export default function SettingsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const {
    themeId,
    themeMode,
    tintIntensity,
    increaseContrast,
    setTheme,
    setThemeMode,
    setTintIntensity,
    setIncreaseContrast,
  } = useTheme();
  const { preference, setPreference } = useI18n();
  const [showOriginals, setShowOriginals] = useShowOriginals();

  // Seeded synchronously; the network call only fills it in on a first launch
  // where no account exists yet.
  const [handle, setHandle] = useState(() => readSessionSync()?.handle ?? null);
  const [cacheCleared, setCacheCleared] = useState(false);

  useEffect(() => {
    if (handle) return;
    let alive = true;
    ensureSession()
      .then((session) => {
        if (alive) setHandle(session.handle);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [handle]);

  return (
    <ScrollView
      contentContainerStyle={[styles.content, { paddingBottom: bottomPad(insets) + Spacing.xl }]}>
      <SettingsSection title={t('settings.appearance')}>
        <SettingsRow label={t('settings.theme')}>
          <Segmented<ThemeId>
            options={THEME_IDS.map((id) => ({ value: id, label: t(`settings.theme.${id}`) }))}
            value={themeId}
            onChange={setTheme}
          />
        </SettingsRow>
        <SettingsRow label={t('settings.mode')}>
          <Segmented<ThemeMode>
            options={MODES.map((mode) => ({ value: mode, label: t(`settings.mode.${mode}`) }))}
            value={themeMode}
            onChange={setThemeMode}
          />
        </SettingsRow>
        <SettingsRow label={t('settings.tint')}>
          <Segmented<TintIntensity>
            options={TINTS.map((tint) => ({ value: tint, label: t(`settings.tint.${tint}`) }))}
            value={tintIntensity}
            onChange={setTintIntensity}
          />
        </SettingsRow>
        <SettingsRow label={t('settings.contrast')}>
          <SettingsToggle value={increaseContrast} onChange={setIncreaseContrast} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('settings.reading')}>
        <SettingsRow label={t('settings.showOriginals')} help={t('settings.showOriginals.help')}>
          <SettingsToggle value={showOriginals} onChange={setShowOriginals} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('settings.language')}>
        <SettingsRow label={t('settings.language')}>
          <Segmented<LanguageId | 'auto'>
            options={LANGUAGES.map((id) => ({ value: id, label: t(`settings.language.${id}`) }))}
            value={preference}
            onChange={setPreference}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('settings.account')}>
        <SettingsRow label={t('settings.handle')} help={t('settings.handle.help')}>
          {/* No handle yet means the account is still being created — say that
              rather than showing a plausible placeholder name. */}
          <ThemedText variant="bodyMedium" tone={handle ? 'primary' : 'tertiary'}>
            {handle ?? t('common.loading')}
          </ThemedText>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('settings.storage')}>
        <SettingsRow label={t('settings.clearCache')} help={t('settings.clearCache.help')}>
          <ThemedButton
            label={cacheCleared ? t('settings.cacheCleared') : t('settings.clearCache')}
            variant="secondary"
            size="sm"
            disabled={cacheCleared}
            onPress={() => {
              clearFeedCache();
              clearCache();
              setCacheCleared(true);
            }}
          />
        </SettingsRow>
      </SettingsSection>

      <View style={styles.about}>
        <ThemedText variant="captionSmall" tone="tertiary" style={styles.centered}>
          {t('settings.slogan')}
        </ThemedText>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  about: {
    paddingTop: Spacing.md,
  },
  centered: {
    textAlign: 'center',
  },
});
