// Settings → 水豚指數.
//
// One number: how many minutes of a sitting you get before the capybara covers
// the feed. The choices stop at 30 and there is no 「關閉」 — see the note at the
// bottom of the screen, which says so out loud rather than leaving people
// hunting for a switch that was never built.

import { CAPYBARA_INDEX_MINUTES, type CapybaraIndex } from '@repo/core';
import { Stack } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Capybara } from '../../components/feed/Capybara';
import { SettingsSection } from '../../components/settings/SettingsList';
import { ThemedButton, ThemedSurface, ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { useT } from '../../libs/i18n';
import { useCapybaraIndex } from '../../libs/prefs';

export default function CapybaraScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useCapybaraIndex();

  return (
    <>
      <Stack.Screen options={{ title: t('settings.capybara') }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}>
        <ThemedSurface variant="card" padded style={styles.preview}>
          <Capybara width={220} />
          <ThemedText variant="bodySmall" tone="secondary" style={styles.centered}>
            {t('settings.capybara.help')}
          </ThemedText>
        </ThemedSurface>

        <SettingsSection title={t('settings.capybara.interval.title')}>
          <View style={styles.choices}>
            {CAPYBARA_INDEX_MINUTES.map((minutes) => (
              <View key={minutes} style={styles.choice}>
                <ThemedButton
                  label={t('settings.capybara.interval', { minutes })}
                  variant={minutes === index ? 'primary' : 'secondary'}
                  fullWidth
                  haptic="selection"
                  onPress={() => setIndex(minutes as CapybaraIndex)}
                />
              </View>
            ))}
          </View>
        </SettingsSection>

        <ThemedText variant="bodySmall" tone="tertiary" style={styles.note}>
          {t('settings.capybara.hold')}
        </ThemedText>
        <ThemedText variant="bodySmall" tone="tertiary" style={styles.note}>
          {t('settings.capybara.noOff')}
        </ThemedText>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  preview: {
    alignItems: 'center',
    gap: Spacing.md,
  },
  centered: {
    textAlign: 'center',
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
    padding: Spacing.sm,
  },
  choice: {
    flexGrow: 1,
    flexBasis: '44%',
  },
  note: {
    paddingHorizontal: Spacing.xs,
  },
});
