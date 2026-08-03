// Static design tokens. Colours are NOT here — they come from `useTheme()`,
// because every one of them has to react when the user changes theme or mode.
// See rule 4 in CLAUDE.md.
//
// The radii are deliberately larger than an iOS app would normally use. xrend is
// 軟; nothing on screen should have a corner you could cut yourself on.

import { Platform } from 'react-native';

export const Spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
  xxxl: 40,
  screenPadding: 20,
  cardPadding: 18,
  sectionSpacing: 28,
} as const;

export const Radius = {
  sm: 10,
  md: 14,
  chip: 16,
  lg: 20,
  card: 24,
  cardLg: 28,
  xl: 32,
  sheet: 36,
  full: 9999,
} as const;

export const IconSize = {
  sm: 16,
  md: 22,
  lg: 30,
  xl: 46,
} as const;

export const Size = {
  minTouchTarget: 44,
  recommendedTouchTarget: 48,
  minBottomClearance: 20,
  avatarSmall: 30,
  avatarMedium: 42,
  reactionPill: 40,
} as const;

/**
 * Bottom padding that clears the home indicator / gesture bar.
 *
 * On an iPhone SE (`inset.bottom === 0`) this is 20pt; on a device with a home
 * indicator (~34) it is 54pt. Add visual air on top if you need it.
 */
export function bottomPad(insets: { bottom: number }): number {
  return Math.max(insets.bottom, 0) + Size.minBottomClearance;
}

/**
 * The tab bar floats: a pill holding the three tabs, and a separate circular
 * compose button beside it. Both sit above the content rather than sitting on a
 * bar the content stops at, which is why every scroll container has to pad for
 * them explicitly — see `tabBarBottomPad()`.
 *
 * `fallbackBottom` is for devices with no home indicator (`inset.bottom === 0`).
 * Without it the pill would touch the bottom edge of the screen.
 */
export const FloatingTabBar = {
  height: 56,
  fabSize: 56,
  iconSize: 20,
  maxWidth: 343,
  pillPaddingHorizontal: 24,
  gap: Spacing.lg,
  fallbackBottom: 23,
} as const;

/**
 * Bottom padding for content scrolling behind the floating tab bar.
 *
 * `bottomPad()` alone is not enough here — that only clears the home indicator,
 * and the pill sits on top of it. Anything using a plain `bottomPad()` under
 * the floating bar ends with its last row hidden behind the pill.
 */
export function tabBarBottomPad(insets: { bottom: number }): number {
  return (
    bottomPad({ bottom: Math.max(insets.bottom, FloatingTabBar.fallbackBottom) }) +
    FloatingTabBar.height
  );
}

export const FontFamily = {
  rounded: Platform.select({
    ios: 'SF Pro Rounded',
    android: 'sans-serif-medium',
    default: undefined,
  }),
  text: Platform.select({
    ios: 'SF Pro Text',
    android: 'sans-serif',
    default: undefined,
  }),
} as const;

/**
 * One scale, no exceptions. Raw `fontSize` / `fontWeight` in a component bypasses
 * this and breaks Dynamic Type support later — use `<ThemedText>` or spread one
 * of these. See rule 2.
 */
export const Typography = {
  displayLarge: {
    fontSize: 34,
    fontWeight: '700' as const,
    lineHeight: 42,
    fontFamily: FontFamily.rounded,
    letterSpacing: 0.2,
  },
  headlineLarge: {
    fontSize: 27,
    fontWeight: '700' as const,
    lineHeight: 34,
    fontFamily: FontFamily.rounded,
    letterSpacing: 0.2,
  },
  headlineMedium: {
    fontSize: 22,
    fontWeight: '600' as const,
    lineHeight: 29,
    fontFamily: FontFamily.rounded,
    letterSpacing: 0.1,
  },
  titleLarge: {
    fontSize: 17,
    fontWeight: '600' as const,
    lineHeight: 23,
    fontFamily: FontFamily.rounded,
    letterSpacing: 0,
  },
  titleMedium: {
    fontSize: 15,
    fontWeight: '600' as const,
    lineHeight: 21,
    fontFamily: FontFamily.rounded,
    letterSpacing: 0,
  },
  titleSmall: {
    fontSize: 13,
    fontWeight: '600' as const,
    lineHeight: 18,
    fontFamily: FontFamily.rounded,
    letterSpacing: 0.1,
  },
  bodyLarge: {
    fontSize: 17,
    fontWeight: '400' as const,
    lineHeight: 27,
    fontFamily: FontFamily.text,
    letterSpacing: 0.1,
  },
  bodyMedium: {
    fontSize: 15,
    fontWeight: '400' as const,
    lineHeight: 24,
    fontFamily: FontFamily.text,
    letterSpacing: 0.1,
  },
  bodySmall: {
    fontSize: 13,
    fontWeight: '400' as const,
    lineHeight: 20,
    fontFamily: FontFamily.text,
    letterSpacing: 0.1,
  },
  caption: {
    fontSize: 12,
    fontWeight: '500' as const,
    lineHeight: 16,
    fontFamily: FontFamily.text,
    letterSpacing: 0.1,
  },
  captionSmall: {
    fontSize: 11,
    fontWeight: '500' as const,
    lineHeight: 14,
    fontFamily: FontFamily.text,
    letterSpacing: 0.2,
  },
} as const;

export type TypographyVariant = keyof typeof Typography;

/** Soft and wide, never sharp. `shadowColor: '#000'` in a component is a bug. */
export const Shadow = {
  none: {},
  subtle: Platform.select({
    ios: {
      shadowColor: '#4A3A2C',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.08,
      shadowRadius: 14,
    },
    android: { elevation: 2 },
    default: {},
  }),
  medium: Platform.select({
    ios: {
      shadowColor: '#4A3A2C',
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.12,
      shadowRadius: 22,
    },
    android: { elevation: 6 },
    default: {},
  }),
  glow: (color: string) =>
    Platform.select({
      ios: {
        shadowColor: color,
        shadowOffset: { width: 0, height: 0 },
        shadowOpacity: 0.35,
        shadowRadius: 18,
      },
      android: { elevation: 8 },
      default: {},
    }),
} as const;

/** Nothing in xrend snaps. Springs are slow and slightly over-damped. */
export const Motion = {
  spring: { damping: 22, stiffness: 190, mass: 0.9 },
  springSoft: { damping: 26, stiffness: 120, mass: 1 },
  duration: { fast: 160, base: 260, slow: 420 },
} as const;
