import type { PostCategory, SourceKind, SourceSummary } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';
import { IconSize, Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import type { DeviceSourceState } from '../../libs/fediverse';
import { useT, type TranslationKey } from '../../libs/i18n';
import { ThemedIconButton, ThemedText } from '../themed';

export interface SourceRowStatus {
  text: string;
  tone: 'error' | 'secondary' | 'tertiary';
}

type Translate = ReturnType<typeof useT>;

/**
 * The status line for a source xrend's server fetches.
 *
 * A preset has no run history to report — it is not in the registry — and
 * 「還沒抓過」 would be a flat lie about a source that has been running since
 * before this account existed. It does not show a post count either: posts
 * imported before sources were attributed carry no `source_id`, so a count next
 * to a preset would read as a total and not be one. The category is the thing
 * that is true about a preset on every row: the operator declared it.
 */
export function serverSourceStatus(source: SourceSummary, t: Translate): SourceRowStatus | null {
  if (source.preset) return null;
  if (source.lastProblem) return { text: t(`sources.problem.${source.lastProblem}`), tone: 'error' };
  if (source.lastRunAt === null) return { text: t('sources.lastRun.never'), tone: 'tertiary' };
  if (source.lastImported) {
    return { text: t('sources.lastRun.imported', { count: source.lastImported }), tone: 'secondary' };
  }
  return { text: t('sources.lastRun.none'), tone: 'tertiary' };
}

/**
 * The status line for a source this phone fetches.
 *
 * `undefined` state means SQLite has answered and there is no row — the source
 * has never been read. `null` means SQLite has not answered yet, and the line
 * says that rather than guessing 「還沒抓過」 for a source that ran an hour ago.
 */
export function deviceSourceStatus(
  state: DeviceSourceState | undefined | null,
  t: Translate
): SourceRowStatus {
  if (state === null) return { text: t('fediverse.status.loading'), tone: 'tertiary' };
  if (!state || state.lastRunAt === null) return { text: t('sources.lastRun.never'), tone: 'tertiary' };
  if (state.lastProblem) {
    return { text: t(`sources.problem.${state.lastProblem}` as TranslationKey), tone: 'error' };
  }
  if (state.lastSampled === 0) return { text: t('sources.problem.empty'), tone: 'tertiary' };
  if (state.lastImported) {
    return { text: t('sources.lastRun.imported', { count: state.lastImported }), tone: 'secondary' };
  }
  return { text: t('sources.lastRun.none'), tone: 'tertiary' };
}

/**
 * One 聯邦來源, whoever fetches it.
 *
 * The second line is the honest part. A source that has never run says so
 * rather than showing 0, a source that ran and got nothing says *that*, and a
 * source that failed says which way it failed — because `auth_required` is
 * permanent and `unreachable` is worth retrying, and a single grey "—" would
 * hide the difference.
 *
 * A person is 人物 and a tag is 頻道 (spec §10.1): the icon says which, and the
 * technical words — actor, outbox, tag timeline — stay on the detail screen.
 */
export function SourceRow({
  label,
  kind,
  category,
  status,
  onPress,
  onRemove,
}: {
  label: string;
  kind: SourceKind;
  category: PostCategory;
  status: SourceRowStatus | null;
  onPress: () => void;
  /** Omitted for a preset: it is not a subscription, so there is nothing to remove. */
  onRemove?: () => void;
}) {
  const { theme } = useTheme();
  const t = useT();

  return (
    <View
      style={[
        styles.row,
        { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder },
      ]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={styles.main}>
        <View
          style={[styles.icon, { backgroundColor: theme.background.tertiary }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants">
          <Ionicons
            name={kind === 'tag' ? 'pricetag-outline' : 'person-outline'}
            size={IconSize.sm}
            color={theme.text.tertiary}
          />
        </View>

        <View style={styles.text}>
          <ThemedText variant="bodyMedium" numberOfLines={1}>
            {label}
          </ThemedText>
          <ThemedText variant="captionSmall" tone={status?.tone ?? 'tertiary'} numberOfLines={1}>
            {status ? `${status.text} · ` : ''}
            {t('sources.category', { category: t(`category.${category}`) })}
          </ThemedText>
        </View>
      </Pressable>

      {onRemove ? (
        <ThemedIconButton
          accessibilityLabel={t('sources.remove', { label })}
          haptic="warning"
          icon={(color, size) => <Ionicons name="close" size={size} color={color} />}
          onPress={onRemove}
        />
      ) : null}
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
