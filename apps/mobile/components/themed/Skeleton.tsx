import { useEffect } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';

/**
 * Cold loads only.
 *
 * If you see this flash on a screen whose data was already in MMKV, that is a
 * bug — seed `useState` from the cache instead of rendering `loading ? … : …`.
 * See rule 10.
 */
export function Skeleton({
  width,
  height = 14,
  radius = Radius.sm,
  style,
}: {
  width?: number | `${number}%`;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useTheme();
  const pulse = useSharedValue(0.5);

  useEffect(() => {
    pulse.value = withRepeat(withTiming(1, { duration: 900 }), -1, true);
  }, [pulse]);

  const animatedStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));

  return (
    <Animated.View
      style={[
        { width, height, borderRadius: radius, backgroundColor: theme.background.tertiary },
        animatedStyle,
        style,
      ]}
    />
  );
}

/** The shape of one PostCard, for the first-ever launch when nothing is cached. */
export function PostCardSkeleton() {
  return (
    <View style={styles.card}>
      <Skeleton width="40%" height={12} />
      <Skeleton width="92%" height={16} style={styles.line} />
      <Skeleton width="70%" height={16} style={styles.line} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingVertical: Spacing.md,
    gap: Spacing.xs,
  },
  line: {
    marginTop: Spacing.xxs,
  },
});
