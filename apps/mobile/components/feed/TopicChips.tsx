import { useRouter } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedText } from '../themed';

/** The `#tags` under a post. Tapping one opens that topic's feed. */
function TopicChipsComponent({ topics }: { topics: readonly string[] }) {
  const router = useRouter();
  const { theme } = useTheme();

  if (topics.length === 0) return null;

  return (
    <View style={styles.row}>
      {topics.map((topic) => (
        <Pressable
          key={topic}
          onPress={() => {
            hapticsBridge.tap();
            router.push({ pathname: '/topic/[name]', params: { name: topic } });
          }}
          accessibilityRole="link"
          accessibilityLabel={`#${topic}`}
          style={({ pressed }) => [
            styles.chip,
            { backgroundColor: theme.background.tertiary, opacity: pressed ? 0.7 : 1 },
          ]}>
          <ThemedText variant="captionSmall" tone="accent">
            #{topic}
          </ThemedText>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xxs,
  },
  chip: {
    // Reads as a small chip but keeps a usable hit area.
    minHeight: 30,
    justifyContent: 'center',
    paddingHorizontal: Spacing.xs,
    paddingVertical: 4,
    borderRadius: Radius.chip,
  },
});

export const TopicChips = memo(TopicChipsComponent);
