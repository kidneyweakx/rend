import { Ionicons } from '@expo/vector-icons';
import { Stack } from 'expo-router';
import { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CapybaraIcon } from '../../components/cups/art/Glyphs';
import { teaPalette } from '../../components/cups/art/palette';
import { ThemedSurface, ThemedText } from '../../components/themed';
import { IconSize, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT, type TranslationKey } from '../../libs/i18n';

type Glyph = React.ComponentProps<typeof Ionicons>['name'];

const SECTIONS: { title: TranslationKey; icon: Glyph; items: TranslationKey[] }[] = [
  {
    title: 'server.does.title',
    icon: 'cloud-outline',
    items: ['server.does.soften', 'server.does.night', 'server.does.moderation', 'server.does.supply'],
  },
  {
    title: 'server.phone.title',
    icon: 'phone-portrait-outline',
    items: [
      'server.phone.cups',
      'server.phone.avoids',
      'server.phone.ranking',
      'server.phone.sources',
      'server.phone.inbox',
    ],
  },
  {
    title: 'server.knows.title',
    icon: 'eye-outline',
    items: ['server.knows.account', 'server.knows.sources', 'server.knows.sync'],
  },
];

/**
 * 伺服器在做什麼 — the client-owned feed, said in a person's words.
 *
 * The spec's §4 table, for the people it is about: what xrend's server does
 * (very little, on purpose), what never leaves this phone, and — the part a
 * privacy page usually leaves out — what the server does get to know. Every
 * line here is a property the code enforces, so none of it is marketing.
 */
export default function ServerScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme, isDark } = useTheme();
  const palette = useMemo(() => teaPalette(theme, isDark), [theme, isDark]);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('server.title') }} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <View style={styles.hero} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <CapybaraIcon palette={palette} width={120} />
        </View>
        <ThemedText variant="bodyMedium">{t('server.lead')}</ThemedText>

        {SECTIONS.map((section) => (
          <ThemedSurface key={section.title} variant="card" padded style={styles.section}>
            <View style={styles.heading}>
              <Ionicons name={section.icon} size={IconSize.md} color={theme.accent} />
              <ThemedText variant="titleMedium">{t(section.title)}</ThemedText>
            </View>
            {section.items.map((item) => (
              <View key={item} style={styles.item}>
                <ThemedText variant="bodySmall" tone="tertiary">
                  ・
                </ThemedText>
                <ThemedText variant="bodySmall" tone="secondary" style={styles.flex}>
                  {t(item)}
                </ThemedText>
              </View>
            ))}
          </ThemedSurface>
        ))}

        <ThemedText variant="captionSmall" tone="tertiary">
          {t('server.footer')}
        </ThemedText>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { gap: Spacing.lg, padding: Spacing.screenPadding },
  hero: { alignItems: 'center', paddingTop: Spacing.sm },
  section: { gap: Spacing.xs },
  heading: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, paddingBottom: Spacing.xxs },
  item: { flexDirection: 'row', gap: Spacing.xxs },
  flex: { flex: 1 },
});
