import { useState, type ReactNode } from 'react';
import {
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { Radius, Size, Spacing, Typography } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ThemedText } from './ThemedText';

export interface ThemedInputProps extends Omit<TextInputProps, 'style' | 'placeholderTextColor'> {
  label?: string;
  /** Shown under the field and switches the border to the error colour. */
  error?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  containerStyle?: StyleProp<ViewStyle>;
}

/**
 * The one text field.
 *
 * The border is the entire state machine: resting is `glassBorder`, focused is
 * the accent, and an error outranks focus so the field cannot look fine while
 * saying something is wrong. Every one of those comes from the theme, so a
 * field looks right on all four palettes in both modes.
 */
export function ThemedInput({
  label,
  error,
  leading,
  trailing,
  containerStyle,
  onFocus,
  onBlur,
  ...inputProps
}: ThemedInputProps) {
  const { theme } = useTheme();
  const [focused, setFocused] = useState(false);

  const borderColor = error
    ? theme.status.error
    : focused
      ? theme.accent
      : theme.glassBorder;

  return (
    <View style={containerStyle}>
      {label ? (
        <ThemedText variant="titleSmall" tone="secondary" style={styles.label}>
          {label}
        </ThemedText>
      ) : null}

      <View
        style={[styles.field, { backgroundColor: theme.background.secondary, borderColor }]}>
        {leading}
        <TextInput
          {...inputProps}
          onFocus={(event) => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            onBlur?.(event);
          }}
          placeholderTextColor={theme.text.tertiary}
          style={[styles.input, { color: theme.text.primary }]}
        />
        {trailing}
      </View>

      {error ? (
        <ThemedText variant="captionSmall" tone="error" style={styles.error}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    marginBottom: Spacing.xs,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    minHeight: Size.minTouchTarget,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
    borderWidth: 1,
  },
  input: {
    ...Typography.bodyMedium,
    flex: 1,
    paddingVertical: Spacing.xs,
  },
  error: {
    marginTop: Spacing.xxs,
  },
});
