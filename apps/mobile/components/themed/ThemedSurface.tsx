import { memo, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Radius, Shadow, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';

export type SurfaceVariant = 'card' | 'elevated' | 'outlined' | 'sunken';

export interface ThemedSurfaceProps {
  children?: ReactNode;
  variant?: SurfaceVariant;
  padded?: boolean;
  radius?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function ThemedSurfaceComponent({
  children,
  variant = 'card',
  padded = false,
  radius = Radius.card,
  style,
  testID,
}: ThemedSurfaceProps) {
  const { theme } = useTheme();

  const base: ViewStyle = {
    borderRadius: radius,
    padding: padded ? Spacing.cardPadding : undefined,
  };

  if (variant === 'card') {
    base.backgroundColor = theme.background.secondary;
    base.borderWidth = 1;
    base.borderColor = theme.glassBorder;
  } else if (variant === 'elevated') {
    base.backgroundColor = theme.background.secondary;
    Object.assign(base, Shadow.medium);
  } else if (variant === 'outlined') {
    base.backgroundColor = 'transparent';
    base.borderWidth = 1;
    base.borderColor = theme.glassBorder;
  } else if (variant === 'sunken') {
    base.backgroundColor = theme.background.tertiary;
  }

  return (
    <View testID={testID} style={[base, style]}>
      {children}
    </View>
  );
}

export const ThemedSurface = memo(ThemedSurfaceComponent);
