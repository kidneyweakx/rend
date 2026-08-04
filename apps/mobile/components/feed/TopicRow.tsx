import type { TopicSummary } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { IconSize, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedSurface, ThemedText } from '../themed';

/**
 * One entry in the topic directory.
 *
 * Shared by the search screen and the feed's topic page so the two cannot drift
 * apart — they are the same list, reached two ways. The subtitle reports
 * softness first and the post count second, on purpose: the directory is
 * ordered by softness, and leading with the count would read as a ranking it
 * deliberately is not.
 */
function TopicRowComponent({ topic }: { topic: TopicSummary }) {
  const t = useT();
  const router = useRouter();
  const { theme } = useTheme();

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`#${topic.name}`}
      onPress={() => {
        hapticsBridge.tap();
        router.push({ pathname: '/topic/[name]', params: { name: topic.name } });
      }}>
      <ThemedSurface variant="card" style={styles.row}>
        <View style={styles.text}>
          <ThemedText variant="titleMedium" tone="accent">
            #{topic.name}
          </ThemedText>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('topic.softness', { percent: Math.round(topic.softness * 100) })} ·{' '}
            {topic.sampled
              ? t('topic.postCount.sampled', { count: topic.postCount })
              : t('topic.postCount', { count: topic.postCount })}
          </ThemedText>
        </View>
        <Ionicons name="chevron-forward" size={IconSize.sm} color={theme.text.tertiary} />
      </ThemedSurface>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
  },
  text: {
    flex: 1,
    gap: 2,
  },
});

export const TopicRow = memo(TopicRowComponent);
