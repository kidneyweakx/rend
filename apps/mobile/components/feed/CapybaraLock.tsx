import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Motion, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { ThemedButton, ThemedText } from '../themed';

interface CapybaraLockProps {
  /** False until the hold has elapsed — you cannot dismiss this instantly. */
  dismissible: boolean;
  onDismiss: () => void;
}

/**
 * 防捲機制: fifteen minutes of scrolling and the feed is replaced by a capybara.
 *
 * Full-bleed and non-scrollable on purpose — the point is that there is nothing
 * left to do here.
 */
export function CapybaraLock({ dismissible, onDismiss }: CapybaraLockProps) {
  const t = useT();
  const { theme } = useTheme();
  const breath = useSharedValue(1);

  useEffect(() => {
    breath.value = withRepeat(
      withTiming(1.06, { duration: Motion.duration.slow * 4 }),
      -1,
      true
    );
  }, [breath]);

  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: breath.value }] }));

  return (
    <View style={[styles.container, { backgroundColor: theme.background.primary }]}>
      <Animated.View style={animatedStyle}>
        <Text style={styles.capybara}>🦫</Text>
      </Animated.View>

      <View style={styles.copy}>
        <ThemedText variant="headlineMedium" style={styles.centered}>
          {t('grind.title')}
        </ThemedText>
        <ThemedText variant="bodyMedium" tone="secondary" style={styles.centered}>
          {t('grind.body')}
        </ThemedText>
      </View>

      <ThemedButton
        label={dismissible ? t('grind.dismiss') : t('grind.wait')}
        onPress={onDismiss}
        disabled={!dismissible}
        size="lg"
        variant="secondary"
        haptic="success"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xl,
    padding: Spacing.screenPadding,
  },
  capybara: {
    fontSize: 96,
    lineHeight: 116,
  },
  copy: {
    gap: Spacing.xs,
    maxWidth: 320,
  },
  centered: {
    textAlign: 'center',
  },
});
