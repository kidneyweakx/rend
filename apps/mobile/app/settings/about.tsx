import { ScrollView, StyleSheet } from 'react-native';
import Constants from 'expo-constants';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  SettingsRow,
  SettingsSection,
} from '../../components/settings/SettingsList';
import { ThemedSurface, ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { useT } from '../../libs/i18n';

export default function AboutScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const version = Constants.expoConfig?.version;

  return (
    <>
      <Stack.Screen options={{ title: t('settings.about') }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}>
        <ThemedSurface variant="card" padded>
          <ThemedText
            variant="headlineMedium"
            tone="secondary"
            style={styles.slogan}
            selectable>
            {t('settings.slogan')}
          </ThemedText>
        </ThemedSurface>

        <SettingsSection title={t('settings.about')}>
          <SettingsRow
            icon="information-circle-outline"
            label={t('settings.about.version')}
            value={version ?? t('common.loading')}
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
  slogan: {
    textAlign: 'center',
  },
});
