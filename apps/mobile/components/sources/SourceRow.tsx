import type { SourceSummary } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';
import { IconSize, Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { ThemedIconButton, ThemedText } from '../themed';

/**
 * One subscribed 聯邦來源.
 *
 * The second line is the honest part. A source that has never run says so
 * rather than showing 0, a source that ran and got nothing says *that*, and a
 * source that failed says which way it failed — because `auth_required` is
 * permanent and `unreachable` is worth retrying, and a single grey "—" would
 * hide the difference.
 */
export function SourceRow({
  source,
  onPress,
  onRemove,
}: {
  source: SourceSummary;
  onPress: () => void;
  onRemove: () => void;
}) {
  const { theme } = useTheme();
  const t = useT();

  const status = source.lastProblem
    ? { text: t(`sources.problem.${source.lastProblem}`), tone: 'error' as const }
    : source.lastRunAt === null
      ? { text: t('sources.lastRun.never'), tone: 'tertiary' as const }
      : source.lastImported
        ? { text: t('sources.lastRun.imported', { count: source.lastImported }), tone: 'secondary' as const }
        : { text: t('sources.lastRun.none'), tone: 'tertiary' as const };

  return (
    <View
      style={[
        styles.row,
        { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder },
      ]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={source.label}
        onPress={onPress}
        style={styles.main}>
        <View
          style={[styles.icon, { backgroundColor: theme.background.tertiary }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants">
          <Ionicons
            name={source.source.kind === 'tag' ? 'pricetag-outline' : 'person-outline'}
            size={IconSize.sm}
            color={theme.text.tertiary}
          />
        </View>

        <View style={styles.text}>
          <ThemedText variant="bodyMedium" numberOfLines={1}>
            {source.label}
          </ThemedText>
          <ThemedText variant="captionSmall" tone={status.tone} numberOfLines={1}>
            {status.text} · {t('sources.category', { category: t(`category.${source.category}`) })}
          </ThemedText>
        </View>
      </Pressable>

      <ThemedIconButton
        accessibilityLabel={t('sources.remove', { label: source.label })}
        haptic="warning"
        icon={(color, size) => <Ionicons name="close" size={size} color={color} />}
        onPress={onRemove}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingLeft: Spacing.sm,
    paddingRight: Spacing.xxs,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minHeight: Size.minTouchTarget,
    paddingVertical: Spacing.xs,
  },
  icon: {
    width: Size.minTouchTarget - Spacing.sm,
    height: Size.minTouchTarget - Spacing.sm,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    gap: Spacing.xxs,
  },
});
