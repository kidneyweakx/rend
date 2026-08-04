// A capybara, drawn.
//
// Not an emoji (🦫 is a beaver — Unicode has no capybara), not a bundled image,
// not a Lottie file. Every part of it is a rounded `View`, which means there is
// no third-party asset licence anywhere near it and, more usefully, that it
// obeys rule 4: the coat is `theme.text.secondary` and the eyes are cut out in
// `theme.background.primary`, so it re-colours itself with the theme instead of
// being a PNG that turns out to be dark-mode-only.
//
// It sits in an onsen because that is where a capybara sits, and because the
// water gives the animation something slow to do: breathing, bobbing, blinking,
// and two ripples. All of it runs on shared values — nothing here re-renders.

import { useEffect } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { Radius } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';

/** The drawing's own coordinate space. `width` scales the whole thing. */
const ART = { width: 240, height: 168 } as const;

const BREATH_MS = 2600;
const BOB_MS = 3400;
const BLINK_GAP_MS = 2600;
const RIPPLE_MS = 3400;

export interface CapybaraProps {
  /** Rendered width in points. The art keeps its aspect ratio. */
  width?: number;
  style?: StyleProp<ViewStyle>;
}

export function Capybara({ width = ART.width, style }: CapybaraProps) {
  const { theme } = useTheme();
  const scale = width / ART.width;

  const breath = useSharedValue(1);
  const bob = useSharedValue(0);
  const blink = useSharedValue(1);
  const rippleNear = useSharedValue(0);
  const rippleFar = useSharedValue(0);

  useEffect(() => {
    breath.value = withRepeat(
      withTiming(1.035, { duration: BREATH_MS, easing: Easing.inOut(Easing.quad) }),
      -1,
      true
    );
    bob.value = withRepeat(
      withTiming(4, { duration: BOB_MS, easing: Easing.inOut(Easing.sin) }),
      -1,
      true
    );
    // Shuts fast, opens a little slower, which is what an eye does. The long
    // delay is the gap between blinks, not the blink itself.
    blink.value = withRepeat(
      withSequence(
        withDelay(BLINK_GAP_MS, withTiming(0.08, { duration: 80 })),
        withTiming(1, { duration: 120 })
      ),
      -1
    );
    rippleNear.value = withRepeat(
      withTiming(1, { duration: RIPPLE_MS, easing: Easing.out(Easing.quad) }),
      -1
    );
    rippleFar.value = withDelay(
      RIPPLE_MS / 2,
      withRepeat(withTiming(1, { duration: RIPPLE_MS, easing: Easing.out(Easing.quad) }), -1)
    );
  }, [blink, bob, breath, rippleFar, rippleNear]);

  const animal = useAnimatedStyle(() => ({
    transform: [{ translateY: bob.value }, { scale: breath.value }],
  }));

  const eye = useAnimatedStyle(() => ({ transform: [{ scaleY: blink.value }] }));

  const near = useAnimatedStyle(() => ({
    opacity: (1 - rippleNear.value) * 0.55,
    transform: [{ scale: 0.8 + rippleNear.value * 0.45 }],
  }));

  const far = useAnimatedStyle(() => ({
    opacity: (1 - rippleFar.value) * 0.35,
    transform: [{ scale: 0.85 + rippleFar.value * 0.4 }],
  }));

  const coat = { backgroundColor: theme.text.secondary };
  const cut = { backgroundColor: theme.background.primary };
  const water = { borderColor: theme.accent };

  return (
    <View
      // Decoration. The copy beside it is what carries the meaning, and a
      // screen reader announcing "capybara, image" adds nothing to that.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width: ART.width * scale, height: ART.height * scale },
        styles.frame,
        style,
      ]}>
      <View style={[styles.art, { transform: [{ scale }] }]}>
        <View style={[styles.waterBack, { backgroundColor: theme.accent }]} />

        <Animated.View style={[styles.animal, animal]}>
          {/* Ear first, so the head covers where it joins on. Everything below
              is one continuous mass on purpose: overlapping rounded rectangles
              of the same colour meet in concave notches, and a capybara has no
              notches — it is a loaf. */}
          <View style={[styles.ear, coat]} />
          <View style={[styles.body, coat]} />
          <View style={[styles.head, coat]} />
          {/* The blunt brick of a snout, stepped down from the brow. This is
              the single feature that stops it reading as a hippo. */}
          <View style={[styles.muzzle, coat]} />

          <Animated.View style={[styles.eye, cut, eye]} />
          <View style={[styles.nostril, cut]} />

          {/* 柚子湯. The one warm thing in the picture, so it gets the accent. */}
          <View style={[styles.yuzuStem, coat]} />
          <View style={[styles.yuzu, { backgroundColor: theme.accent }]} />
        </Animated.View>

        {/* Drawn over the animal, not behind it: this is what puts the capybara
            *in* the water rather than on top of it. It does not bob with the
            body, which is the whole trick — the waterline stays put. */}
        <View style={[styles.waterFront, { backgroundColor: theme.accent }]} />
        <Animated.View style={[styles.rippleFar, water, far]} />
        <Animated.View style={[styles.rippleNear, water, near]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  art: {
    width: ART.width,
    height: ART.height,
  },
  animal: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  waterBack: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 108,
    bottom: 0,
    opacity: 0.18,
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
  },
  waterFront: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 108,
    bottom: 0,
    opacity: 0.25,
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
  },
  rippleNear: {
    position: 'absolute',
    left: 42,
    top: 116,
    width: 140,
    height: 24,
    borderRadius: Radius.full,
    borderWidth: 2,
  },
  rippleFar: {
    position: 'absolute',
    left: 14,
    top: 110,
    width: 196,
    height: 36,
    borderRadius: Radius.full,
    borderWidth: 2,
  },
  body: {
    position: 'absolute',
    left: 26,
    top: 52,
    width: 146,
    height: 90,
    borderRadius: 45,
  },
  head: {
    position: 'absolute',
    left: 138,
    top: 40,
    width: 88,
    height: 72,
    borderRadius: 28,
  },
  muzzle: {
    position: 'absolute',
    left: 196,
    top: 64,
    width: 36,
    height: 48,
    borderRadius: 18,
  },
  ear: {
    position: 'absolute',
    left: 148,
    top: 26,
    width: 22,
    height: 18,
    borderRadius: 11,
  },
  eye: {
    position: 'absolute',
    left: 180,
    top: 60,
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  nostril: {
    position: 'absolute',
    left: 217,
    top: 78,
    width: 8,
    height: 5,
    borderRadius: 3,
  },
  yuzu: {
    position: 'absolute',
    left: 174,
    top: 16,
    width: 24,
    height: 24,
    borderRadius: Radius.full,
  },
  yuzuStem: {
    position: 'absolute',
    left: 184,
    top: 8,
    width: 5,
    height: 9,
    borderRadius: 3,
  },
});
