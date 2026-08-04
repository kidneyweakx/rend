import { useCallback, useRef } from 'react';
import { Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedText } from '../themed';

export interface Segment {
  key: string;
  label: string;
}

interface SegmentedTabsProps {
  segments: Segment[];
  /** Live horizontal offset of the pager, in points. */
  scrollX: SharedValue<number>;
  /** Width of one page, so `scrollX / pageWidth` is the fractional page index. */
  pageWidth: number;
  /** The settled page. Drives label weight only — never the indicator. */
  activeIndex: number;
  onSelect: (index: number) => void;
}

/**
 * Underline segmented tabs whose indicator follows the pager continuously.
 *
 * The indicator is driven straight off the pager's scroll offset on the UI
 * thread, so it tracks a half-finished drag and comes back with the user if
 * they change their mind. Snapping it on release would throw away the only
 * thing the gesture actually buys over a pair of buttons.
 *
 * Positions come from `onLayout` rather than assuming equal-width tabs: the
 * labels are translated, and "全部" and "Topics" are nowhere near the same
 * width.
 */
export function SegmentedTabs({
  segments,
  scrollX,
  pageWidth,
  activeIndex,
  onSelect,
}: SegmentedTabsProps) {
  const { theme } = useTheme();
  const layouts = useSharedValue<{ x: number; width: number }[]>([]);
  const measured = useRef<({ x: number; width: number } | undefined)[]>([]);

  const handleLayout = useCallback(
    (index: number) => (event: LayoutChangeEvent) => {
      const { x, width } = event.nativeEvent.layout;
      measured.current[index] = { x, width };

      // Publish only once every tab has reported, so the indicator never
      // renders against a half-measured row.
      const complete = segments.every((_, i) => measured.current[i] !== undefined);
      if (!complete) return;
      layouts.value = segments.map((_, i) => measured.current[i] ?? { x: 0, width: 0 });
    },
    [layouts, segments]
  );

  const indicatorStyle = useAnimatedStyle(() => {
    const list = layouts.value;
    if (list.length === 0 || pageWidth <= 0) return { opacity: 0, width: 0 };

    const progress = Math.min(Math.max(scrollX.value / pageWidth, 0), list.length - 1);
    const lower = Math.floor(progress);
    const from = list[lower];
    const to = list[Math.min(lower + 1, list.length - 1)];
    if (!from || !to) return { opacity: 0, width: 0 };

    const fraction = progress - lower;
    return {
      opacity: 1,
      width: from.width + (to.width - from.width) * fraction,
      transform: [{ translateX: from.x + (to.x - from.x) * fraction }],
    };
  });

  return (
    <View style={styles.row}>
      {segments.map((segment, index) => {
        const active = index === activeIndex;
        return (
          <Pressable
            key={segment.key}
            onLayout={handleLayout(index)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={segment.label}
            onPress={() => {
              if (active) return;
              hapticsBridge.selection();
              onSelect(index);
            }}
            style={styles.tab}>
            <ThemedText variant="titleMedium" tone={active ? 'primary' : 'tertiary'}>
              {segment.label}
            </ThemedText>
          </Pressable>
        );
      })}

      <Animated.View
        pointerEvents="none"
        style={[styles.indicator, { backgroundColor: theme.accent }, indicatorStyle]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: Spacing.xl,
    paddingHorizontal: Spacing.screenPadding,
  },
  tab: {
    justifyContent: 'center',
    minHeight: Size.minTouchTarget,
    paddingBottom: Spacing.xs,
  },
  indicator: {
    position: 'absolute',
    bottom: 0,
    // Anchored at 0, not at the row's padding: Yoga measures a child's `x` from
    // the parent's border box, so the measured values already include the
    // horizontal padding. Adding it again would offset the underline by 20pt.
    left: 0,
    height: 2,
    borderRadius: Radius.sm,
  },
});
