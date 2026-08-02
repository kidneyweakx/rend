import { useEffect } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Motion, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedButton, ThemedText } from '../themed';

// Fixed offsets, not random: the same celebration every time, and no
// `Math.random()` on a render path.
const SPARKS = [
  { emoji: '🎉', x: -110, y: -70, delay: 0 },
  { emoji: '🧋', x: 96, y: -96, delay: 80 },
  { emoji: '☁️', x: -84, y: 74, delay: 150 },
  { emoji: '🫠', x: 112, y: 58, delay: 220 },
  { emoji: '✨', x: 0, y: -132, delay: 300 },
] as const;

/**
 * What 「算了啦」 does. The draft is already gone by the time this renders — this
 * is the reward for not posting it.
 */
export function WhateverCelebration({ visible, onDone }: { visible: boolean; onDone: () => void }) {
  const t = useT();
  const { theme } = useTheme();

  useEffect(() => {
    if (visible) hapticsBridge.success();
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDone}>
      <View style={[styles.backdrop, { backgroundColor: theme.background.primary }]}>
        <View style={styles.stage}>
          {SPARKS.map((spark) => (
            <Spark key={spark.emoji} {...spark} visible={visible} />
          ))}
          <Text style={styles.center}>🥳</Text>
        </View>

        <View style={styles.copy}>
          <ThemedText variant="headlineMedium" style={styles.centered}>
            {t('whatever.title')}
          </ThemedText>
          <ThemedText variant="bodyMedium" tone="secondary" style={styles.centered}>
            {t('whatever.body')}
          </ThemedText>
        </View>

        <ThemedButton label={t('whatever.done')} onPress={onDone} size="lg" haptic="tap" />
      </View>
    </Modal>
  );
}

function Spark({
  emoji,
  x,
  y,
  delay,
  visible,
}: {
  emoji: string;
  x: number;
  y: number;
  delay: number;
  visible: boolean;
}) {
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = visible
      ? withDelay(
          delay,
          withSequence(
            withSpring(1, Motion.spring),
            withDelay(500, withTiming(0, { duration: Motion.duration.slow }))
          )
        )
      : 0;
  }, [delay, progress, visible]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateX: x * progress.value },
      { translateY: y * progress.value },
      { scale: 0.6 + progress.value * 0.5 },
    ],
  }));

  return (
    <Animated.Text style={[styles.spark, animatedStyle]} accessibilityElementsHidden>
      {emoji}
    </Animated.Text>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xl,
    padding: Spacing.screenPadding,
  },
  stage: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 200,
    height: 200,
  },
  center: {
    fontSize: 84,
    lineHeight: 100,
  },
  spark: {
    position: 'absolute',
    fontSize: 34,
    lineHeight: 40,
  },
  copy: {
    gap: Spacing.xs,
    maxWidth: 320,
  },
  centered: {
    textAlign: 'center',
  },
});
