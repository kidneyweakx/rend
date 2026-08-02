import type { HeatReport } from '@repo/core';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useEffect } from 'react';
import { Motion, Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT, type TranslationKey } from '../../libs/i18n';
import { ThemedText } from '../themed';

/**
 * How hot the draft is, and *why* — every chip shows the exact substring that
 * fired, straight out of `analyzeHeat()`. We never tell someone their post looks
 * political without being able to point at the word (rule 8).
 */
export function HeatMeter({ heat }: { heat: HeatReport }) {
  const t = useT();
  const { theme } = useTheme();
  const fill = useSharedValue(0);

  useEffect(() => {
    fill.value = withSpring(heat.score, Motion.springSoft);
  }, [fill, heat.score]);

  const barStyle = useAnimatedStyle(() => ({
    width: `${Math.min(100, Math.max(0, fill.value * 100))}%`,
  }));

  const tone =
    heat.level === 'hot'
      ? theme.status.error
      : heat.level === 'warm'
        ? theme.status.warning
        : theme.status.success;

  // Distinct matches only — repeating 「垃圾」 four times should not produce four
  // identical chips.
  const shown = [...new Map(heat.signals.map((signal) => [signal.match, signal])).values()].slice(
    0,
    6
  );

  return (
    <View style={styles.container}>
      <View style={styles.headline}>
        <ThemedText variant="captionSmall" tone="tertiary">
          {t(`compose.heat.${heat.level}`)}
        </ThemedText>
      </View>

      <View style={[styles.track, { backgroundColor: theme.background.tertiary }]}>
        <Animated.View style={[styles.fill, { backgroundColor: tone }, barStyle]} />
      </View>

      {shown.length > 0 ? (
        <View style={styles.chips}>
          {shown.map((signal) => (
            <View
              key={`${signal.kind}:${signal.match}`}
              style={[styles.chip, { backgroundColor: theme.background.tertiary }]}>
              <ThemedText variant="captionSmall" tone="secondary">
                {t(`compose.signal.${signal.kind}` as TranslationKey)}
              </ThemedText>
              <ThemedText variant="captionSmall" tone="tertiary">
                {signal.match}
              </ThemedText>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.xs,
  },
  headline: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  track: {
    height: 6,
    borderRadius: Radius.full,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: Radius.full,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xxs,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xxs,
    paddingHorizontal: Spacing.xs,
    paddingVertical: 4,
    borderRadius: Radius.chip,
  },
});
