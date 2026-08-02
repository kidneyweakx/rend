import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  SettingsRow,
  SettingsSection,
} from '../../components/settings/SettingsList';
import { formatByteSize } from '../../components/settings/formatByteSize';
import { ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { clearFeedCache } from '../../libs/feed/feed-cache';
import { useI18n, useT } from '../../libs/i18n';
import { cache, clearCache } from '../../libs/storage';

export default function StorageScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { language } = useI18n();
  const { theme } = useTheme();
  const [cacheBytes, setCacheBytes] = useState(() => cache.byteSize);
  const [cacheCleared, setCacheCleared] = useState(false);

  useFocusEffect(
    useCallback(() => {
      setCacheBytes(cache.byteSize);
      setCacheCleared(false);
    }, [])
  );

  const handleClearCache = () => {
    clearFeedCache();
    clearCache();
    setCacheBytes(cache.byteSize);
    setCacheCleared(true);
  };

  return (
    <>
      <Stack.Screen options={{ title: t('settings.storage') }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}>
        <ThemedText variant="bodyMedium" tone="secondary">
          {t('settings.storage.subtitle')}
        </ThemedText>
        <SettingsSection title={t('settings.storage')}>
          <SettingsRow
            icon="server-outline"
            label={t('settings.storage.cacheSize')}
            value={formatByteSize(cacheBytes, language)}
          />
          <SettingsRow
            icon="trash-outline"
            iconColor={theme.status.warning}
            label={
              cacheCleared
                ? t('settings.cacheCleared')
                : t('settings.clearCache')
            }
            description={t('settings.clearCache.help')}
            disabled={cacheCleared}
            haptic="warning"
            onPress={handleClearCache}
            trailing="none"
          />
        </SettingsSection>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
});
