import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { readableTextOn, ThemedSurface, ThemedText } from '../themed';

export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <ThemedText variant="titleSmall" tone="tertiary" style={styles.sectionTitle}>
        {title}
      </ThemedText>
      <ThemedSurface variant="card" style={styles.card}>
        {children}
      </ThemedSurface>
    </View>
  );
}

export function SettingsRow({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowLabel}>
        <ThemedText variant="bodyMedium">{label}</ThemedText>
        {help ? (
          <ThemedText variant="captionSmall" tone="tertiary">
            {help}
          </ThemedText>
        ) : null}
      </View>
      {children}
    </View>
  );
}

export function SettingsToggle({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  const { theme } = useTheme();
  return (
    <Switch
      value={value}
      onValueChange={(next) => {
        hapticsBridge.selection();
        onChange(next);
      }}
      trackColor={{ true: theme.accent, false: theme.background.tertiary }}
    />
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

/** A small horizontal picker. Every segment meets the 44pt touch floor. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
}) {
  const { theme } = useTheme();

  return (
    <View style={styles.segmented}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => {
              hapticsBridge.selection();
              onChange(option.value);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            style={[
              styles.segment,
              {
                backgroundColor: selected ? theme.accent : theme.background.tertiary,
              },
            ]}>
            <ThemedText
              variant="captionSmall"
              tone={selected ? 'primary' : 'secondary'}
              style={selected ? { color: readableTextOn(theme.accent) } : undefined}>
              {option.label}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.xs,
  },
  sectionTitle: {
    paddingHorizontal: Spacing.xs,
  },
  card: {
    paddingHorizontal: Spacing.cardPadding,
    paddingVertical: Spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    minHeight: Size.minTouchTarget + 8,
    paddingVertical: Spacing.xs,
  },
  rowLabel: {
    flex: 1,
    gap: 2,
  },
  segmented: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: Spacing.xxs,
  },
  segment: {
    justifyContent: 'center',
    minHeight: Size.minTouchTarget,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
  },
});
