import { memo, type ReactNode } from 'react';
import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Motion, Radius, Size } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { readableTextOn } from './contrast';
import type { ButtonHaptic } from './ThemedButton';

export interface ThemedIconButtonProps {
  /** Required — an icon with no label is invisible to a screen reader. */
  accessibilityLabel: string;
  icon: (color: string, size: number) => ReactNode;
  onPress?: () => void;
  variant?: 'plain' | 'filled' | 'accent';
  size?: number;
  disabled?: boolean;
  haptic?: ButtonHaptic;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function ThemedIconButtonComponent({
  accessibilityLabel,
  icon,
  onPress,
  variant = 'plain',
  size = Size.minTouchTarget,
  disabled = false,
  haptic = 'tap',
  style,
  testID,
}: ThemedIconButtonProps) {
  const { theme } = useTheme();
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  const backgroundColor =
    variant === 'accent'
      ? theme.accent
      : variant === 'filled'
        ? theme.background.tertiary
        : 'transparent';
  const iconColor = variant === 'accent' ? readableTextOn(theme.accent) : theme.text.secondary;

  return (
    <Animated.View style={[animatedStyle, style]}>
      <Pressable
        onPress={() => {
          if (disabled) return;
          if (haptic === 'selection') hapticsBridge.selection();
          else if (haptic === 'tap') hapticsBridge.tap();
          else if (haptic === 'success') hapticsBridge.success();
          else if (haptic === 'warning') hapticsBridge.warning();
          onPress?.();
        }}
        onPressIn={() => {
          if (!disabled) scale.value = withSpring(0.94, Motion.spring);
        }}
        onPressOut={() => {
          scale.value = withSpring(1, Motion.spring);
        }}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled }}
        testID={testID}
        style={({ pressed }) => [
          styles.base,
          {
            // Never smaller than the minimum touch target, whatever `size` says.
            width: Math.max(size, Size.minTouchTarget),
            height: Math.max(size, Size.minTouchTarget),
            borderRadius: Radius.full,
            backgroundColor,
            opacity: disabled ? 0.4 : pressed ? 0.85 : 1,
          },
        ]}>
        {icon(iconColor, Math.round(size * 0.45))}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export const ThemedIconButton = memo(ThemedIconButtonComponent);
