import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useRef, type ReactNode } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { IconSize, Motion, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { readableTextOn, ThemedText } from '../themed';

/** Wide enough for the icon and a two-character label without crowding either. */
const ACTION_WIDTH = 96;

/**
 * Swipe a settings row left to reveal one destructive action.
 *
 * The gesture is not the only way to reach it — the row underneath keeps its
 * own `onPress`, and a hidden action is not an action for anyone who does not
 * know it is there. This is the shortcut, not the door.
 *
 * `enabled={false}` is a real state rather than a missing handler: the last
 * credential cannot be removed, and a row that slides open onto a button that
 * always fails is worse than one that does not move.
 */
export function SwipeToRemove({
  label,
  onRemove,
  enabled = true,
  children,
}: {
  /** Shown on the action and read out by the screen reader. */
  label: string;
  onRemove: () => void;
  enabled?: boolean;
  children: ReactNode;
}) {
  const { theme } = useTheme();
  const swipeable = useRef<SwipeableMethods>(null);

  const renderRightActions = useCallback(
    (progress: SharedValue<number>) => (
      <RemoveAction
        label={label}
        progress={progress}
        onPress={() => {
          // Closed first, because the row usually survives the tap: removal is
          // confirmed in an alert, and both cancelling and a failed request
          // leave it on screen. A row still hanging open afterwards would be
          // the only thing claiming something happened.
          swipeable.current?.close();
          hapticsBridge.warning();
          onRemove();
        }}
      />
    ),
    [label, onRemove]
  );

  return (
    <ReanimatedSwipeable
      ref={swipeable}
      enabled={enabled}
      friction={2}
      // Half the action is enough to mean it. Any further and a deliberate
      // swipe springs back, which reads as the gesture not being supported.
      rightThreshold={ACTION_WIDTH / 2}
      dragOffsetFromRightEdge={16}
      overshootRight={false}
      // The library's default is a very stiff spring. This is the app's, which
      // is softer — but not `springSoft`, which lags behind a released finger.
      animationOptions={Motion.spring}
      renderRightActions={renderRightActions}
      // The row itself is transparent — it sits on the section card. Without a
      // background here the red action shows straight through the text.
      childrenContainerStyle={{ backgroundColor: theme.background.secondary }}>
      {children}
    </ReanimatedSwipeable>
  );
}

function RemoveAction({
  label,
  progress,
  onPress,
}: {
  label: string;
  progress: SharedValue<number>;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  const foreground = readableTextOn(theme.status.error);

  // Fades in over the first half of the swipe, so the panel reads as one colour
  // until it is open far enough to actually be tapped.
  const contentStyle = useAnimatedStyle(() => ({
    opacity: Math.min(progress.value * 2, 1),
  }));

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.action, { backgroundColor: theme.status.error }]}>
      <Animated.View style={[styles.actionContent, contentStyle]}>
        <Ionicons name="trash-outline" size={IconSize.md} color={foreground} />
        <ThemedText variant="captionSmall" style={{ color: foreground }}>
          {label}
        </ThemedText>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  action: {
    width: ACTION_WIDTH,
    minHeight: Size.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionContent: {
    alignItems: 'center',
    gap: Spacing.xxs,
  },
});
