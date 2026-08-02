import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '../../components/settings/SettingsList';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import type { Session } from '@repo/core';
import { ensureSession, readSessionSync } from '../../libs/api/session';
import { useI18n, useT } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';

export default function SettingsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { themeId } = useTheme();
  const { preference } = useI18n();
  const [showOriginals, setShowOriginals] = useShowOriginals();

  // Seeded synchronously from MMKV. `failed` is a real state: a first launch
  // that could not reach the API has no account yet, and leaving the row saying
  // 「等一下…」 forever would claim work is still happening when it stopped.
  const [account, setAccount] = useState<Session | null>(readSessionSync);
  const [accountFailed, setAccountFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (account) return;

    let alive = true;
    setAccountFailed(false);
    ensureSession()
      .then((session) => {
        if (alive) setAccount(session);
      })
      .catch(() => {
        if (alive) setAccountFailed(true);
      });

    return () => {
      alive = false;
    };
  }, [account, attempt]);

  const accountValue = account
    ? account.handle
    : accountFailed
      ? t('error.offline')
      : t('common.loading');

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.content,
        { paddingBottom: bottomPad(insets) + Spacing.xl },
      ]}
      showsVerticalScrollIndicator={false}>
      <SettingsSection title={t('settings.appearance')}>
        <SettingsRow
          icon="color-palette-outline"
          label={t('settings.appearance')}
          description={t('settings.appearance.subtitle')}
          value={t(`settings.theme.${themeId}`)}
          onPress={() => router.push('/settings/appearance')}
        />
        <SettingsRow
          icon="language-outline"
          label={t('settings.language')}
          description={t('settings.language.subtitle')}
          value={t(`settings.language.${preference}`)}
          onPress={() => router.push('/settings/language')}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.reading')}>
        <SettingsSwitchRow
          icon="reader-outline"
          label={t('settings.showOriginals')}
          description={t('settings.showOriginals.help')}
          value={showOriginals}
          onValueChange={setShowOriginals}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.account')}>
        <SettingsRow
          icon="person-circle-outline"
          label={t('settings.handle')}
          description={t('settings.handle.help')}
          value={accountValue}
          onPress={accountFailed ? () => setAttempt((current) => current + 1) : undefined}
          trailing="none"
        />
        {/* Only rendered when the instance actually federates — the server
            returns null otherwise, and inventing an address nobody can reach
            would be worse than saying nothing. */}
        {account?.fediverseHandle ? (
          <SettingsRow
            icon="planet-outline"
            label={t('settings.fediverse')}
            description={t('settings.fediverse.help')}
            value={account.fediverseHandle}
            trailing="none"
          />
        ) : null}
      </SettingsSection>

      <SettingsSection title={t('settings.storage')}>
        <SettingsRow
          icon="server-outline"
          label={t('settings.storage')}
          description={t('settings.storage.subtitle')}
          onPress={() => router.push('/settings/storage')}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.about')}>
        <SettingsRow
          icon="information-circle-outline"
          label={t('settings.about')}
          description={t('settings.slogan')}
          onPress={() => router.push('/settings/about')}
        />
      </SettingsSection>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
});
