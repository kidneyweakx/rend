import { StyleSheet, Text, View } from 'react-native';
import { Spacing } from '../../constants/DesignSystem';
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

export function FeedEmpty({ onCompose }: { onCompose: () => void }) {
  const t = useT();
  return (
    <View style={styles.centered}>
      <Text style={styles.emoji}>☁️</Text>
      <ThemedText variant="headlineMedium" style={styles.center}>
        {t('feed.empty.title')}
      </ThemedText>
      <ThemedText variant="bodyMedium" tone="secondary" style={styles.center}>
        {t('feed.empty.body')}
      </ThemedText>
      <ThemedButton label={t('feed.empty.action')} onPress={onCompose} size="lg" />
    </View>
  );
}

export function FeedError({ code, onRetry }: { code: ApiErrorCode; onRetry: () => void }) {
  const t = useT();
  return (
    <View style={styles.centered}>
      <Text style={styles.emoji}>🫠</Text>
      <ThemedText variant="headlineMedium" style={styles.center}>
        {t('feed.error.title')}
      </ThemedText>
      <ThemedText variant="bodyMedium" tone="secondary" style={styles.center}>
        {t(`error.${code}` as TranslationKey)}
      </ThemedText>
      <ThemedButton label={t('common.retry')} onPress={onRetry} variant="secondary" size="lg" />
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
  emoji: {
    fontSize: 56,
    lineHeight: 68,
  },
  center: {
    textAlign: 'center',
  },
  end: {
    paddingVertical: Spacing.xl,
  },
});
