import { memo } from 'react';
import { StyleSheet, Text, type StyleProp, type TextProps, type TextStyle } from 'react-native';
import { Typography, type TypographyVariant } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';

export type TextTone = 'primary' | 'secondary' | 'tertiary' | 'accent' | 'error' | 'success';

export interface ThemedTextProps extends Omit<TextProps, 'style'> {
  variant?: TypographyVariant;
  tone?: TextTone;
  /**
   * Multiplies the variant's font size. This is how the 字詞降溫器 shrinks a hot
   * post — see `visualDamping()` in @repo/core. Leave it alone everywhere else.
   */
  scale?: number;
  style?: StyleProp<TextStyle>;
}

function ThemedTextComponent({
  variant = 'bodyMedium',
  tone = 'primary',
  scale,
  style,
  ...rest
}: ThemedTextProps) {
  const { theme } = useTheme();

  const color =
    tone === 'accent'
      ? theme.accent
      : tone === 'error'
        ? theme.status.error
        : tone === 'success'
          ? theme.status.success
          : theme.text[tone];

  const typography = Typography[variant];
  const scaled =
    scale && scale !== 1
      ? {
          fontSize: Math.round(typography.fontSize * scale),
          lineHeight: Math.round(typography.lineHeight * scale),
        }
      : null;

  return <Text {...rest} style={StyleSheet.flatten([typography, { color }, scaled, style])} />;
}

export const ThemedText = memo(ThemedTextComponent);
