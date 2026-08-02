import { StyleSheet, Text, View } from 'react-native';
import { Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { ThemedText } from '../themed';

/**
 * 宵夜模式. Rendered only when the *server* says the feed is in night mode —
 * the device clock does not get a vote, so everyone is in night mode together
 * and nobody can opt out by changing their timezone.
 */
export function NightSnackBanner() {
  const t = useT();
  const { theme } = useTheme();

  return (
    <View style={[styles.banner, { backgroundColor: theme.accentSoft }]}>
      <Text style={styles.emoji}>🍢</Text>
      <View style={styles.copy}>
        <ThemedText variant="titleSmall">{t('night.banner.title')}</ThemedText>
        <ThemedText variant="bodySmall" tone="secondary">
          {t('night.banner.body')}
        </ThemedText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.card,
  },
  emoji: {
    fontSize: 26,
    lineHeight: 32,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
});
