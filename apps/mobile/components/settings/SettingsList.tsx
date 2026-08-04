import {
  Children,
  Fragment,
  isValidElement,
  type ReactNode,
} from 'react';
import {
  Pressable,
  StyleSheet,
  Switch,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { IconSize, Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedIconButton, ThemedSurface, ThemedText } from '../themed';

type IoniconName = keyof typeof Ionicons.glyphMap;
type RowHaptic = 'tap' | 'selection' | 'success' | 'warning' | 'none';

function triggerHaptic(haptic: RowHaptic): void {
  if (haptic === 'tap') hapticsBridge.tap();
  else if (haptic === 'selection') hapticsBridge.selection();
  else if (haptic === 'success') hapticsBridge.success();
  else if (haptic === 'warning') hapticsBridge.warning();
}

export function SettingsHeader({
  title,
  subtitle,
  onBack,
  right,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  right?: ReactNode;
}) {
  const t = useT();

  return (
    <View style={styles.header}>
      {onBack ? (
        <ThemedIconButton
          accessibilityLabel={t('common.back')}
          icon={(color, size) => (
            <Ionicons name="arrow-back" size={size} color={color} />
          )}
          onPress={onBack}
          variant="filled"
        />
      ) : null}
      <View style={styles.headerCopy}>
        <ThemedText variant="headlineLarge">{title}</ThemedText>
        {subtitle ? (
          <ThemedText variant="bodySmall" tone="secondary">
            {subtitle}
          </ThemedText>
        ) : null}
      </View>
      {right ? <View style={styles.headerRight}>{right}</View> : null}
    </View>
  );
}

export function SettingsSection({
  title,
  children,
  style,
}: {
  title?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useTheme();
  const items = Children.toArray(children).filter(
    (child) =>
      isValidElement(child) &&
      (child.props as { hidden?: boolean }).hidden !== true
  );

  if (items.length === 0) return null;

  return (
    <View style={[styles.section, style]}>
      {title ? (
        <ThemedText variant="titleSmall" tone="secondary" style={styles.sectionTitle}>
          {title}
        </ThemedText>
      ) : null}
      <ThemedSurface variant="card" style={styles.card}>
        {items.map((child, index) => (
          <Fragment key={index}>
            {child}
            {index < items.length - 1 ? (
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  styles.separator,
                  { backgroundColor: theme.glassBorder },
                ]}
              />
            ) : null}
          </Fragment>
        ))}
      </ThemedSurface>
    </View>
  );
}

/**
 * The identity card at the top of the settings screen.
 *
 * Not pressable and with no chevron, unlike the equivalent in most apps: an
 * xrend handle is assigned, unchangeable, and there is no profile to edit. A
 * row that looks tappable but goes nowhere is a worse lie than no row.
 *
 * The monogram is the first character of the real handle. Nothing here is
 * generated — if the account has no fediverse address the second line is
 * omitted rather than filled in with a plausible-looking one (rule 8).
 */
export function SettingsProfileCard({
  handle,
  subtitle,
}: {
  handle: string;
  subtitle?: string;
}) {
  const { theme } = useTheme();
  // Spread rather than `charAt`, so a handle starting with an emoji or any
  // other surrogate pair does not get sliced in half.
  const monogram = [...handle][0] ?? '';

  return (
    <ThemedSurface variant="card" style={styles.profile}>
      <View style={[styles.monogram, { backgroundColor: theme.background.tertiary }]}>
        <ThemedText variant="headlineMedium" tone="accent">
          {monogram}
        </ThemedText>
      </View>
      <View style={styles.profileCopy}>
        <ThemedText variant="titleLarge" numberOfLines={1}>
          {handle}
        </ThemedText>
        {subtitle ? (
          <ThemedText variant="bodySmall" tone="secondary" numberOfLines={1}>
            {subtitle}
          </ThemedText>
        ) : null}
      </View>
    </ThemedSurface>
  );
}

function RowShell({
  children,
  onPress,
  accessibilityLabel,
  disabled = false,
  haptic = 'tap',
}: {
  children: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  disabled?: boolean;
  haptic?: RowHaptic;
}) {
  const { theme } = useTheme();

  if (!onPress) {
    return <View style={styles.row}>{children}</View>;
  }

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        triggerHaptic(haptic);
        onPress();
      }}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: theme.background.tertiary },
        disabled && styles.disabled,
      ]}>
      {children}
    </Pressable>
  );
}

export function SettingsRow({
  icon,
  label,
  description,
  value,
  valueAccent = false,
  iconColor,
  destructive = false,
  onPress,
  right,
  trailing,
  disabled = false,
  haptic = 'tap',
  hidden = false,
}: {
  icon: IoniconName;
  label: string;
  description?: string;
  value?: string;
  valueAccent?: boolean;
  iconColor?: string;
  destructive?: boolean;
  onPress?: () => void;
  right?: ReactNode;
  trailing?: 'chevron' | 'none';
  disabled?: boolean;
  haptic?: RowHaptic;
  hidden?: boolean;
}) {
  const { theme } = useTheme();

  if (hidden) return null;

  const showChevron = (trailing ?? (onPress ? 'chevron' : 'none')) === 'chevron';
  const resolvedIconColor = destructive
    ? theme.status.error
    : iconColor ?? theme.accent;

  return (
    <RowShell
      accessibilityLabel={label}
      disabled={disabled}
      haptic={haptic}
      onPress={onPress}>
      <View style={styles.rowLeading}>
        <View style={styles.iconSlot}>
          <Ionicons name={icon} size={IconSize.md} color={resolvedIconColor} />
        </View>
        <View style={styles.rowCopy}>
          <ThemedText
            variant="titleMedium"
            tone={destructive ? 'error' : 'primary'}>
            {label}
          </ThemedText>
          {description ? (
            <ThemedText variant="bodySmall" tone="secondary">
              {description}
            </ThemedText>
          ) : null}
        </View>
      </View>
      <View style={styles.rowTrailing}>
        {value ? (
          <ThemedText
            variant="bodySmall"
            tone={valueAccent ? 'accent' : 'secondary'}
            numberOfLines={1}>
            {value}
          </ThemedText>
        ) : null}
        {right}
        {showChevron ? (
          <Ionicons
            name="chevron-forward"
            size={IconSize.sm}
            color={theme.text.tertiary}
          />
        ) : null}
      </View>
    </RowShell>
  );
}

export function SettingsSwitchRow({
  icon,
  label,
  description,
  value,
  onValueChange,
  iconColor,
  disabled = false,
  hidden = false,
}: {
  icon: IoniconName;
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  iconColor?: string;
  disabled?: boolean;
  hidden?: boolean;
}) {
  const { theme } = useTheme();

  if (hidden) return null;

  return (
    <View style={[styles.row, disabled && styles.disabled]}>
      <View style={styles.rowLeading}>
        <View style={styles.iconSlot}>
          <Ionicons
            name={icon}
            size={IconSize.md}
            color={iconColor ?? theme.accent}
          />
        </View>
        <View style={styles.rowCopy}>
          <ThemedText variant="titleMedium">{label}</ThemedText>
          {description ? (
            <ThemedText variant="bodySmall" tone="secondary">
              {description}
            </ThemedText>
          ) : null}
        </View>
      </View>
      <Switch
        accessibilityLabel={label}
        disabled={disabled}
        hitSlop={Spacing.xs}
        ios_backgroundColor={theme.background.tertiary}
        onValueChange={(next) => {
          hapticsBridge.selection();
          onValueChange(next);
        }}
        thumbColor={theme.text.primary}
        trackColor={{
          false: theme.background.tertiary,
          true: theme.accent,
        }}
        value={value}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.screenPadding,
    paddingVertical: Spacing.sm,
  },
  headerCopy: {
    flex: 1,
    gap: Spacing.xxs,
  },
  headerRight: {
    minHeight: Size.minTouchTarget,
    justifyContent: 'center',
  },
  section: {
    gap: Spacing.xs,
  },
  sectionTitle: {
    paddingHorizontal: Spacing.xs,
  },
  card: {
    overflow: 'hidden',
  },
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
  },
  monogram: {
    width: Size.avatarMedium,
    height: Size.avatarMedium,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileCopy: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.xxs,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
  },
  row: {
    minHeight: Size.minTouchTarget + Spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.xs,
  },
  rowLeading: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  iconSlot: {
    width: IconSize.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.xxs,
  },
  rowTrailing: {
    maxWidth: '44%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.xs,
  },
  disabled: {
    opacity: 0.45,
  },
});
