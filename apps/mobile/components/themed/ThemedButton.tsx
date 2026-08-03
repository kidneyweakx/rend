import { memo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Motion, Radius, Typography } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { readableTextOn } from './contrast';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'destructive'
  | 'destructive-ghost'
  | 'outline';
export type ButtonSize = 'sm' | 'md' | 'lg';
export type ButtonShape = 'pill' | 'rounded';
export type ButtonHaptic = 'selection' | 'tap' | 'success' | 'warning' | 'none';

interface SizeSpec {
  minHeight: number;
  paddingH: number;
  gap: number;
  font: TextStyle;
}

const SIZE_STYLES: Record<ButtonSize, SizeSpec> = {
  sm: { minHeight: 36, paddingH: 14, gap: 6, font: Typography.titleSmall },
  // 44 is the iOS HIG / WCAG 2.5.5 floor — do not lower it.
  md: { minHeight: 44, paddingH: 20, gap: 8, font: Typography.titleMedium },
  lg: { minHeight: 54, paddingH: 26, gap: 8, font: Typography.titleLarge },
};

const SHAPE_RADIUS: Record<ButtonShape, number> = {
  pill: Radius.full,
  rounded: Radius.card,
};

export interface ThemedButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: ButtonShape;
  disabled?: boolean;
  loading?: boolean;
  /**
   * Stretches horizontally via `alignSelf: 'stretch'` — never grows in height.
   * For two buttons side by side, wrap each in `<View style={{ flex: 1 }}>` and
   * pass `fullWidth` on the inner button.
   */
  fullWidth?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
  haptic?: ButtonHaptic;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  /** Override the primary fill. Defaults to `theme.accent`. */
  accent?: string;
  testID?: string;
}

function ThemedButtonComponent({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  shape = 'pill',
  disabled = false,
  loading = false,
  fullWidth = false,
  icon,
  iconRight,
  haptic,
  accessibilityLabel,
  style,
  textStyle,
  accent: accentOverride,
  testID,
}: ThemedButtonProps) {
  const { theme } = useTheme();
  const accent = accentOverride ?? theme.accent;
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const isDisabled = disabled || loading;

  const handlePressIn = () => {
    if (isDisabled) return;
    scale.value = withSpring(0.97, Motion.spring);
  };
  const handlePressOut = () => {
    scale.value = withSpring(1, Motion.spring);
  };
  const handlePress = () => {
    if (isDisabled) return;
    const effective: ButtonHaptic = haptic ?? (variant === 'primary' ? 'selection' : 'tap');
    if (effective === 'selection') hapticsBridge.selection();
    else if (effective === 'tap') hapticsBridge.tap();
    else if (effective === 'success') hapticsBridge.success();
    else if (effective === 'warning') hapticsBridge.warning();
    onPress?.();
  };

  const spec = SIZE_STYLES[size];

  let backgroundColor = 'transparent';
  let borderColor = 'transparent';
  let borderWidth = 0;
  let textColor = theme.text.primary;
  let fontWeight: TextStyle['fontWeight'] = '600';

  if (variant === 'primary') {
    backgroundColor = accent;
    // Never hardcode white here — a pale accent would swallow the label.
    textColor = readableTextOn(accent);
    fontWeight = '700';
  } else if (variant === 'secondary') {
    backgroundColor = theme.background.tertiary;
    borderColor = theme.glassBorder;
    borderWidth = 1;
  } else if (variant === 'ghost') {
    textColor = theme.text.secondary;
  } else if (variant === 'outline') {
    borderColor = accent;
    borderWidth = 1.5;
    textColor = accent;
    fontWeight = '700';
  } else if (variant === 'destructive') {
    backgroundColor = theme.status.error;
    textColor = readableTextOn(theme.status.error);
    fontWeight = '700';
  } else if (variant === 'destructive-ghost') {
    textColor = theme.status.error;
    fontWeight = '700';
  }

  return (
    <Animated.View style={[animatedStyle, fullWidth ? styles.fullWidth : undefined, style]}>
      <Pressable
        onPress={handlePress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        disabled={isDisabled}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled: isDisabled, busy: loading }}
        testID={testID}
        style={({ pressed }) => [
          styles.base,
          {
            minHeight: spec.minHeight,
            paddingHorizontal: spec.paddingH,
            gap: spec.gap,
            backgroundColor,
            borderColor,
            borderWidth,
            borderRadius: SHAPE_RADIUS[shape],
            opacity: isDisabled ? 0.4 : pressed ? 0.9 : 1,
            alignSelf: fullWidth ? 'stretch' : 'auto',
          },
        ]}>
        {loading ? (
          <ActivityIndicator size="small" color={textColor} />
        ) : icon ? (
          <View style={styles.iconSlot}>{icon}</View>
        ) : null}
        <Text numberOfLines={1} style={[spec.font, { color: textColor, fontWeight }, textStyle]}>
          {label}
        </Text>
        {!loading && iconRight ? <View style={styles.iconSlot}>{iconRight}</View> : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullWidth: {
    alignSelf: 'stretch',
  },
  iconSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export const ThemedButton = memo(ThemedButtonComponent);
