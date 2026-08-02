import { ScrollView, StyleSheet } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  SettingsRow,
  SettingsSection,
} from '../../components/settings/SettingsList';
import { ThemedText } from '../../components/themed';
import {
  IconSize,
  Spacing,
  bottomPad,
} from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import {
  LANGUAGE_IDS,
  useI18n,
  useT,
  type LanguageId,
} from '../../libs/i18n';

const LANGUAGE_OPTIONS: (LanguageId | 'auto')[] = ['auto', ...LANGUAGE_IDS];

export default function LanguageScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { preference, setPreference } = useI18n();

  return (
    <>
      <Stack.Screen options={{ title: t('settings.language') }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}>
        <ThemedText variant="bodyMedium" tone="secondary">
          {t('settings.language.subtitle')}
        </ThemedText>
        <SettingsSection title={t('settings.language')}>
          {LANGUAGE_OPTIONS.map((id) => {
            const selected = preference === id;

            return (
              <SettingsRow
                key={id}
                icon={id === 'auto' ? 'phone-portrait-outline' : 'language-outline'}
                label={t(`settings.language.${id}`)}
                haptic="selection"
                onPress={() => setPreference(id)}
                right={
                  selected ? (
                    <Ionicons
                      name="checkmark"
                      size={IconSize.md}
                      color={theme.accent}
                    />
                  ) : null
                }
                trailing="none"
              />
            );
          })}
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
