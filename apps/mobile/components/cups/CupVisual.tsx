import type { Topping } from "@repo/core";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Motion, Radius, Shadow, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { useT, type TranslationKey } from "../../libs/i18n";
import { ThemedText } from "../themed";

export interface CupVisualProps {
  toppings: readonly Topping[];
  summary: string;
  emptyLabel: string;
  appliedLabel: string;
  feedbackToken: number;
}

export function CupVisual({
  appliedLabel,
  emptyLabel,
  feedbackToken,
  summary,
  toppings,
}: CupVisualProps) {
  const { theme } = useTheme();
  const t = useT();
  const reducedMotion = useReducedMotion();
  const translateX = useSharedValue(0);
  const rotation = useSharedValue(0);
  const toppingsY = useSharedValue(0);
  const statusOpacity = useSharedValue(0);

  useEffect(() => {
    if (feedbackToken === 0) return;

    if (reducedMotion) {
      translateX.value = withTiming(0, { duration: 150 });
      rotation.value = withTiming(0, { duration: 150 });
      toppingsY.value = withTiming(0, { duration: 150 });
      statusOpacity.value = withSequence(
        withTiming(1, { duration: 75 }),
        withTiming(0, { duration: 75 }),
      );
      return;
    }

    translateX.value = withSequence(
      withTiming(-4, { duration: 45 }),
      withTiming(7, { duration: 90 }),
      withTiming(-6, { duration: 90 }),
      withTiming(3, { duration: 80 }),
      withSpring(0, Motion.springSoft),
    );
    rotation.value = withSequence(
      withTiming(-3, { duration: 45 }),
      withTiming(7, { duration: 90 }),
      withTiming(-6, { duration: 90 }),
      withTiming(3, { duration: 80 }),
      withSpring(0, Motion.springSoft),
    );
    toppingsY.value = withDelay(
      45,
      withSequence(
        withTiming(-3, { duration: 60 }),
        withTiming(5, { duration: 90 }),
        withTiming(-3, { duration: 90 }),
        withTiming(1, { duration: 70 }),
        withSpring(0, Motion.springSoft),
      ),
    );
    statusOpacity.value = withSequence(
      withDelay(285, withTiming(1, { duration: 70 })),
      withDelay(55, withTiming(0, { duration: 90 })),
    );
  }, [
    feedbackToken,
    reducedMotion,
    rotation,
    statusOpacity,
    toppingsY,
    translateX,
  ]);

  const cupStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { rotate: `${rotation.value}deg` },
    ],
  }));
  const toppingsStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: toppingsY.value }],
  }));
  const statusStyle = useAnimatedStyle(() => ({
    opacity: statusOpacity.value,
  }));

  return (
    <View
      accessible
      accessibilityLabel={summary}
      accessibilityRole="image"
      style={styles.container}
    >
      <Animated.View style={[styles.cupStage, cupStyle]}>
        <View
          style={[
            styles.straw,
            {
              backgroundColor: theme.accent,
              borderColor: theme.accent,
            },
          ]}
        />
        <View
          style={[
            styles.cupBody,
            {
              backgroundColor: theme.accentSoft,
              borderColor: theme.accent,
            },
          ]}
        >
          <View
            style={[
              styles.lid,
              {
                backgroundColor: theme.background.secondary,
                borderColor: theme.accent,
              },
            ]}
          />
          <Animated.View style={[styles.toppings, toppingsStyle]}>
            {toppings.length > 0 ? (
              toppings.map((topping) => (
                <View
                  key={topping.id}
                  accessible
                  accessibilityLabel={`${topping.label}, ${t(`cups.topping.strength.${topping.strength}` as TranslationKey)}`}
                  style={[
                    styles.topping,
                    {
                      backgroundColor: theme.background.secondary,
                      borderColor: theme.accent,
                    },
                  ]}
                >
                  <ThemedText
                    variant="captionSmall"
                    numberOfLines={2}
                    style={styles.toppingLabel}
                  >
                    {topping.label}
                  </ThemedText>
                </View>
              ))
            ) : (
              <ThemedText
                variant="caption"
                tone="secondary"
                style={styles.emptyLabel}
              >
                {emptyLabel}
              </ThemedText>
            )}
          </Animated.View>
        </View>
      </Animated.View>

      <Animated.View
        accessibilityLiveRegion="polite"
        pointerEvents="none"
        style={[styles.status, statusStyle]}
      >
        <ThemedText variant="caption" tone="success">
          {appliedLabel}
        </ThemedText>
      </Animated.View>
      <ThemedText
        selectable
        variant="caption"
        tone="secondary"
        style={styles.summary}
      >
        {summary}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    gap: Spacing.xs,
    paddingVertical: Spacing.sm,
  },
  cupStage: {
    alignItems: "center",
    height: 190,
    justifyContent: "flex-end",
    width: 160,
  },
  straw: {
    borderRadius: Radius.full,
    borderWidth: 1,
    height: 76,
    position: "absolute",
    right: 42,
    top: 0,
    transform: [{ rotate: "10deg" }],
    width: 10,
    zIndex: 1,
  },
  cupBody: {
    borderBottomLeftRadius: Radius.card,
    borderBottomRightRadius: Radius.card,
    borderTopLeftRadius: Radius.lg,
    borderTopRightRadius: Radius.lg,
    borderWidth: 2,
    height: 148,
    justifyContent: "flex-end",
    paddingBottom: Spacing.sm,
    width: 116,
    ...Shadow.subtle,
  },
  lid: {
    borderRadius: Radius.full,
    borderWidth: 2,
    height: 26,
    left: -7,
    position: "absolute",
    top: -12,
    width: 130,
    zIndex: 2,
  },
  toppings: {
    alignItems: "center",
    alignContent: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.xs,
    justifyContent: "center",
    minHeight: 92,
    paddingHorizontal: Spacing.xs,
  },
  topping: {
    alignItems: "center",
    borderRadius: Radius.full,
    borderWidth: 1,
    height: 43,
    justifyContent: "center",
    paddingHorizontal: 2,
    width: 43,
  },
  toppingLabel: {
    textAlign: "center",
  },
  emptyLabel: {
    textAlign: "center",
  },
  status: {
    minHeight: 16,
  },
  summary: {
    maxWidth: 300,
    textAlign: "center",
  },
});
