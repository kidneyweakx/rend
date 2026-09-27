import { StyleSheet, Text, View } from 'react-native';
import { Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT, type TranslationKey } from '../../libs/i18n';
import type { ApiErrorCode } from '../../libs/api/client';
import { PostCardSkeleton, ThemedButton, ThemedText } from '../themed';

/**
 * The three honest states for a data-driven screen (rule 8): loading, real
 * content, or a clear "we have nothing". There is no fourth state where the
 * feed shows something plausible it made up.
 */

/** Cold launch only — nothing has ever been cached on this device. */
export function FeedLoading() {
  return (
    <View style={styles.list}>
      <PostCardSkeleton />
      <PostCardSkeleton />
      <PostCardSkeleton />
    </View>
  );
}

/**
 * The disc an empty state sits behind. The emoji is deliberate — an Ionicon
 * here would be more consistent with the rest of the chrome and less like this
 * app. It is decoration, so it stays hidden from screen readers; the heading
 * underneath already says what happened.
 */
function StateBadge({ emoji }: { emoji: string }) {
  const { theme } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.badge, { backgroundColor: theme.background.tertiary }]}>
      <Text style={styles.emoji}>{emoji}</Text>
    </View>
  );
}

export function FeedEmpty({
  filtered,
  onAdjust,
  onCompose,
  onMenu,
}: {
  filtered?: boolean;
  onAdjust?: () => void;
  onCompose: () => void;
  /** 聯邦飲料單 — more supply is a menu away, never a relaxed rule. */
  onMenu?: () => void;
}) {
  const t = useT();
  const action = filtered && onAdjust ? onAdjust : onCompose;
  return (
    <View style={styles.centered}>
      <StateBadge emoji="☁️" />
      <ThemedText variant="headlineMedium" style={styles.center}>
        {t(filtered ? 'feed.empty.filtered.title' : 'feed.empty.title')}
      </ThemedText>
      <ThemedText variant="bodyMedium" tone="secondary" style={styles.center}>
        {t(filtered ? 'feed.empty.filtered.body' : 'feed.empty.body')}
      </ThemedText>
      <ThemedButton
        label={t(filtered ? 'feed.empty.filtered.action' : 'feed.empty.action')}
        onPress={action}
      />
      {onMenu ? (
        <ThemedButton variant="ghost" label={t('menu.entry.title')} onPress={onMenu} />
      ) : null}
    </View>
  );
}

export function FeedError({ code, onRetry }: { code: ApiErrorCode; onRetry: () => void }) {
  const t = useT();
  return (
    <View style={styles.centered}>
      <StateBadge emoji="🫠" />
      <ThemedText variant="headlineMedium" style={styles.center}>
        {t('feed.error.title')}
      </ThemedText>
      <ThemedText variant="bodyMedium" tone="secondary" style={styles.center}>
        {t(`error.${code}` as TranslationKey)}
      </ThemedText>
      <ThemedButton label={t('common.retry')} onPress={onRetry} variant="secondary" />
    </View>
  );
}

export function FeedEnd() {
  const t = useT();
  return (
    <ThemedText variant="caption" tone="tertiary" style={[styles.center, styles.end]}>
      {t('feed.end')}
    </ThemedText>
  );
}

export function FeedModelFallback({ reason }: { reason: string }) {
  const { theme } = useTheme();
  const t = useT();
  const reasonKey = `feed.modelFallback.reason.${reason}` as TranslationKey;
  return (
    <View
      accessibilityRole="alert"
      style={[
        styles.fallback,
        { backgroundColor: theme.background.tertiary },
      ]}
    >
      <ThemedText variant="titleSmall">
        {t("feed.modelFallback.title")}
      </ThemedText>
      <ThemedText variant="bodySmall" tone="secondary">
        {t("feed.modelFallback.detail", { reason: t(reasonKey) })}
      </ThemedText>
    </View>
  );
}

/**
 * §16.1: the sync failed but the phone has posts. The feed stays; this line
 * says the posts are what the phone had, not what xrend has now.
 */
export function FeedStale({ onRetry }: { onRetry: () => void }) {
  const { theme } = useTheme();
  const t = useT();
  return (
    <View
      accessibilityRole="alert"
      style={[styles.notice, { backgroundColor: theme.background.tertiary }]}
    >
      <ThemedText variant="bodySmall" tone="secondary" style={styles.noticeText}>
        {t('feed.stale')}
      </ThemedText>
      <ThemedButton size="sm" variant="ghost" label={t('common.retry')} onPress={onRetry} />
    </View>
  );
}

/**
 * §6.2: after the one refill, fewer than a page survived this cup's filters.
 * Said, with the way out, rather than quietly relaxing anything.
 */
export function FeedThin({ onAdjust, onMenu }: { onAdjust: () => void; onMenu?: () => void }) {
  const { theme } = useTheme();
  const t = useT();
  return (
    <View style={[styles.notice, { backgroundColor: theme.background.tertiary }]}>
      <ThemedText variant="bodySmall" tone="secondary" style={styles.noticeText}>
        {t('feed.thin')}
      </ThemedText>
      <ThemedButton
        size="sm"
        variant="ghost"
        label={t('feed.empty.filtered.action')}
        onPress={onAdjust}
      />
      {onMenu ? (
        <ThemedButton size="sm" variant="ghost" label={t('menu.title')} onPress={onMenu} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: Spacing.md,
    paddingHorizontal: Spacing.screenPadding,
  },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.xxl,
    paddingVertical: Spacing.xxxl,
  },
  badge: {
    width: Size.recommendedTouchTarget + Spacing.md,
    height: Size.recommendedTouchTarget + Spacing.md,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.xxs,
  },
  emoji: {
    // Not part of the type scale — this is an illustration glyph sized to the
    // badge, not text (rule 2 covers the latter).
    fontSize: 30,
    lineHeight: 38,
  },
  center: {
    textAlign: 'center',
  },
  end: {
    paddingVertical: Spacing.xl,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingLeft: Spacing.sm,
    paddingRight: Spacing.xxs,
    borderRadius: Radius.md,
  },
  noticeText: {
    flex: 1,
    paddingVertical: Spacing.xs,
  },
  fallback: {
    gap: Spacing.xxs,
    marginHorizontal: Spacing.screenPadding,
    marginTop: Spacing.xs,
    padding: Spacing.sm,
    borderRadius: Radius.md,
  },
});
