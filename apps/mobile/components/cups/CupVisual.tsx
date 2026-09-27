import type { IceLevel, SweetnessLevel, Topping } from "@repo/core";
import { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  ClipPath,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";
import { Motion, Radius, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { useT, type TranslationKey } from "../../libs/i18n";
import { ThemedText } from "../themed";
import {
  CapybaraShape,
  Sparkle,
  STRENGTH_RADIUS,
  ToppingShape,
} from "./art/Glyphs";
import { teaPalette } from "./art/palette";

export interface CupVisualProps {
  toppings: readonly Topping[];
  sweetness: SweetnessLevel;
  ice: IceLevel;
  summary: string;
  emptyLabel: string;
  appliedLabel: string;
  feedbackToken: number;
}

/**
 * The drawing's own coordinate space, in points. Fixed rather than scaled: the
 * labels are real text laid over the picture, and real text should not be
 * scaled by a transform.
 */
const ART = { width: 320, height: 250 } as const;

const CUP_PATH =
  "M102,62 L218,62 L205,218 Q204,226 196,226 L124,226 Q116,226 115,218 Z";

/**
 * Where the 0–5 加料 sit, top to bottom — so the leader lines to the label
 * column never have to cross.
 */
const BALL_SLOTS = [
  [176, 180],
  [148, 186],
  [190, 205],
  [163, 209],
  [135, 206],
] as const;

const LABEL_X = 226;
const LABEL_SLOT_Y = [104, 130, 156, 182, 208] as const;

/** 甜度 is drawn as brown-sugar streaks down the wall: 無糖 none, 全糖 four. */
const SYRUP_STREAKS: Record<SweetnessLevel, number> = {
  0: 0,
  25: 1,
  50: 2,
  75: 3,
  100: 4,
};

/** 冰量 is drawn as cubes: 去冰 none, 多冰 four. */
const ICE_CUBES: Record<IceLevel, number> = {
  extra: 4,
  normal: 3,
  less: 1,
  none: 0,
};
const ICE_SLOTS = [
  [140, 104, -12],
  [177, 108, 10],
  [158, 130, 4],
  [127, 134, -6],
] as const;

const STRAW = { x1: 188, y1: 6, x2: 150, y2: 214 } as const;

export function CupVisual({
  appliedLabel,
  emptyLabel,
  feedbackToken,
  ice,
  summary,
  sweetness,
  toppings,
}: CupVisualProps) {
  const { theme, isDark } = useTheme();
  const t = useT();
  const reducedMotion = useReducedMotion();
  const palette = useMemo(() => teaPalette(theme, isDark), [theme, isDark]);

  const translateX = useSharedValue(0);
  const rotation = useSharedValue(0);
  const toppingsY = useSharedValue(0);
  const idle = useSharedValue(0);
  const breath = useSharedValue(1);
  const twinkle = useSharedValue(0.5);
  const statusOpacity = useSharedValue(0);

  // Idle life: the capybara breathes, the pearls settle, the sparkles glint.
  // Slow, and off entirely under Reduce Motion — a still picture is a
  // complete picture.
  useEffect(() => {
    if (reducedMotion) {
      idle.value = 0;
      breath.value = 1;
      twinkle.value = 0.6;
      return;
    }
    idle.value = withRepeat(
      withTiming(-1.6, { duration: 2400, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
    breath.value = withRepeat(
      withTiming(1.03, { duration: 2600, easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );
    twinkle.value = withRepeat(
      withTiming(1, { duration: 1800, easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );
  }, [breath, idle, reducedMotion, twinkle]);

  // §8.6: the recipe is already written when this runs; the animation only
  // says so. Anticipation, two-and-a-bit shakes, follow-through on the
  // toppings, a soft settle — under 500ms. Reduce Motion gets a 150ms
  // crossfade and the words 「已搖好」.
  useEffect(() => {
    if (feedbackToken === 0) return;

    if (reducedMotion) {
      translateX.value = withTiming(0, { duration: 150 });
      rotation.value = withTiming(0, { duration: 150 });
      toppingsY.value = withTiming(0, { duration: 150 });
      statusOpacity.value = withSequence(
        withTiming(1, { duration: 75 }),
        withDelay(600, withTiming(0, { duration: 75 })),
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
        withTiming(-6, { duration: 60 }),
        withTiming(5, { duration: 90 }),
        withTiming(-3, { duration: 90 }),
        withTiming(1, { duration: 70 }),
        withSpring(0, Motion.springSoft),
      ),
    );
    statusOpacity.value = withSequence(
      withDelay(285, withTiming(1, { duration: 70 })),
      withDelay(700, withTiming(0, { duration: 160 })),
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
    transform: [{ translateY: toppingsY.value + idle.value }],
  }));
  const capybaraStyle = useAnimatedStyle(() => ({
    transform: [{ scale: breath.value }],
  }));
  const sparkleStyle = useAnimatedStyle(() => ({ opacity: twinkle.value }));
  const statusStyle = useAnimatedStyle(() => ({
    opacity: statusOpacity.value,
  }));

  const shown = toppings.slice(0, BALL_SLOTS.length);
  const streaks = SYRUP_STREAKS[sweetness];
  const cubes = ICE_CUBES[ice];

  return (
    <View
      accessible
      accessibilityLabel={summary}
      accessibilityRole="image"
      style={styles.container}
    >
      <View style={styles.stage}>
        {/* Backdrop: a warm halo, the counter, a few glints. */}
        <Svg
          width={ART.width}
          height={ART.height}
          style={StyleSheet.absoluteFill}
        >
          <Ellipse cx={160} cy={140} rx={112} ry={100} fill={palette.halo} />
          <Rect
            x={4}
            y={226}
            width={312}
            height={14}
            rx={7}
            fill={palette.counter}
          />
          <Line
            x1={10}
            y1={226.5}
            x2={310}
            y2={226.5}
            stroke={palette.counterEdge}
            strokeWidth={1}
          />
          <Ellipse cx={160} cy={228} rx={54} ry={5} fill={palette.shadow} />
          <Ellipse cx={50} cy={233} rx={44} ry={4} fill={palette.shadow} />
        </Svg>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, sparkleStyle]}
        >
          <Svg width={ART.width} height={ART.height}>
            <Sparkle x={62} y={52} size={6} color={palette.sparkle} />
            <Sparkle x={250} y={34} size={4.5} color={palette.sparkle} />
            <Sparkle x={86} y={112} size={3.5} color={palette.sparkle} />
          </Svg>
        </Animated.View>

        {/* 水豚店長, breathing. */}
        <Animated.View style={[styles.capybara, capybaraStyle]}>
          <Svg width={100} height={75} viewBox="0 -2 114 86">
            <CapybaraShape palette={palette} />
          </Svg>
        </Animated.View>

        {/* The drink. Everything in here shakes together. */}
        <Animated.View style={[StyleSheet.absoluteFill, styles.cupPivot, cupStyle]}>
          <Svg
            width={ART.width}
            height={ART.height}
            style={StyleSheet.absoluteFill}
          >
            <Defs>
              <ClipPath id="cupInside">
                <Path d={CUP_PATH} />
              </ClipPath>
              <ClipPath id="aboveLid">
                <Rect x={0} y={0} width={ART.width} height={58} />
              </ClipPath>
              <LinearGradient id="tea" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={palette.tea} />
                <Stop offset="1" stopColor={palette.teaDeep} />
              </LinearGradient>
            </Defs>

            <Path d={CUP_PATH} fill={palette.cupFill} />

            <G clipPath="url(#cupInside)">
              {/* The straw's submerged half, seen through the tea. */}
              <Line
                {...STRAW}
                stroke={palette.straw}
                strokeWidth={12}
                strokeLinecap="round"
              />
              <Path
                d="M90,92 Q115,84 140,92 T190,92 T240,92 V240 H90 Z"
                fill="url(#tea)"
                opacity={0.9}
              />
              <Path
                d="M108,100 Q140,92 162,104 T212,98"
                fill="none"
                stroke={palette.milk}
                strokeWidth={7}
                strokeLinecap="round"
              />
              <Path
                d="M118,118 Q146,110 170,122"
                fill="none"
                stroke={palette.milk}
                strokeWidth={4}
                strokeLinecap="round"
              />
              {Array.from({ length: streaks }, (_, index) => {
                const y = 104 + index * 28;
                return (
                  <G key={index}>
                    <Path
                      d={`M${106 + index * 2},${y} C${126},${y + 10} ${112},${y + 22} ${132},${y + 32}`}
                      fill="none"
                      stroke={palette.syrup}
                      strokeWidth={6}
                      strokeLinecap="round"
                    />
                    <Path
                      d={`M${214 - index * 2},${y + 8} C${194},${y + 18} ${208},${y + 30} ${188},${y + 40}`}
                      fill="none"
                      stroke={palette.syrup}
                      strokeWidth={5}
                      strokeLinecap="round"
                    />
                  </G>
                );
              })}
              {ICE_SLOTS.slice(0, cubes).map(([x, y, rotate], index) => (
                <G key={index} transform={`rotate(${rotate} ${x} ${y})`}>
                  <Rect
                    x={x - 11}
                    y={y - 11}
                    width={22}
                    height={22}
                    rx={5}
                    fill={palette.ice}
                    stroke={palette.iceEdge}
                    strokeWidth={1.4}
                  />
                  <Line
                    x1={x - 6}
                    y1={y - 6}
                    x2={x + 1}
                    y2={y - 6}
                    stroke={palette.iceEdge}
                    strokeWidth={2}
                    strokeLinecap="round"
                  />
                </G>
              ))}
            </G>

            {/* 封膜: the sealed film Taiwanese shops press on, with its print. */}
            <Rect
              x={96}
              y={55}
              width={128}
              height={12}
              rx={6}
              fill={palette.lidRim}
            />
            <Ellipse cx={160} cy={58} rx={60} ry={6.5} fill={palette.lidFilm} />
            {[124, 142, 160, 196].map((x) => (
              <Ellipse
                key={x}
                cx={x}
                cy={58}
                rx={3}
                ry={1.6}
                fill={palette.lidPrint}
              />
            ))}
            <Ellipse cx={178.5} cy={58} rx={8} ry={3} fill={palette.shadow} />

            {/* The straw above the film. */}
            <G clipPath="url(#aboveLid)">
              <Line
                {...STRAW}
                stroke={palette.straw}
                strokeWidth={12}
                strokeLinecap="round"
              />
              <Line
                {...STRAW}
                stroke={palette.strawStripe}
                strokeWidth={12}
                strokeDasharray="5 9"
              />
            </G>

            <Line
              x1={113}
              y1={78}
              x2={123}
              y2={206}
              stroke={palette.cupSheen}
              strokeWidth={5}
              strokeLinecap="round"
            />
            <Path
              d={CUP_PATH}
              fill="none"
              stroke={palette.cupStroke}
              strokeWidth={2.5}
              strokeLinejoin="round"
            />
          </Svg>

          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, toppingsStyle]}
          >
            <Svg width={ART.width} height={ART.height}>
              {shown.map((topping, index) => {
                const [cx, cy] = BALL_SLOTS[index]!;
                return (
                  <ToppingShape
                    key={topping.id}
                    kind={topping.kind}
                    cx={cx}
                    cy={cy}
                    r={STRENGTH_RADIUS[topping.strength]}
                    palette={palette}
                  />
                );
              })}
            </Svg>
          </Animated.View>
        </Animated.View>

        {/* Labels are text, not paint: the label is what a topping *is*
            (§8.1) — the drawing only decorates it. */}
        <Svg
          width={ART.width}
          height={ART.height}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        >
          {shown.length > 0 ? (
            shown.map((topping, index) => {
              const [cx, cy] = BALL_SLOTS[index]!;
              const r = STRENGTH_RADIUS[topping.strength];
              return (
                <Line
                  key={topping.id}
                  x1={cx + r * 0.7}
                  y1={cy - r * 0.5}
                  x2={LABEL_X}
                  y2={LABEL_SLOT_Y[index]!}
                  stroke={palette.leader}
                  strokeWidth={1}
                  strokeDasharray="2 3"
                />
              );
            })
          ) : (
            <Line
              x1={176}
              y1={200}
              x2={LABEL_X}
              y2={LABEL_SLOT_Y[3]}
              stroke={palette.leader}
              strokeWidth={1}
              strokeDasharray="2 3"
            />
          )}
        </Svg>
        {shown.length > 0 ? (
          shown.map((topping, index) => (
            <View
              key={topping.id}
              accessible
              accessibilityLabel={`${topping.label}, ${t(`cups.topping.strength.${topping.strength}` as TranslationKey)}`}
              style={[
                styles.label,
                {
                  top: LABEL_SLOT_Y[index]! - 11,
                  backgroundColor: theme.background.secondary,
                  borderColor: theme.glassBorder,
                },
              ]}
            >
              <ThemedText variant="captionSmall" numberOfLines={1}>
                {topping.label}
              </ThemedText>
            </View>
          ))
        ) : (
          <View
            style={[
              styles.label,
              {
                top: LABEL_SLOT_Y[3] - 11,
                backgroundColor: theme.background.secondary,
                borderColor: theme.glassBorder,
              },
            ]}
          >
            <ThemedText variant="captionSmall" tone="secondary" numberOfLines={1}>
              {emptyLabel}
            </ThemedText>
          </View>
        )}
      </View>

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
  stage: {
    height: ART.height,
    width: ART.width,
  },
  capybara: {
    height: 75,
    left: 2,
    position: "absolute",
    top: 158,
    transformOrigin: "bottom",
    width: 100,
  },
  cupPivot: {
    transformOrigin: "160px 226px",
  },
  label: {
    borderRadius: Radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    height: 22,
    justifyContent: "center",
    left: LABEL_X,
    maxWidth: ART.width - LABEL_X,
    paddingHorizontal: Spacing.xs,
    position: "absolute",
  },
  status: {
    minHeight: 16,
  },
  summary: {
    maxWidth: 300,
    textAlign: "center",
  },
});
