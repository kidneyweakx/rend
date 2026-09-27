// The shop front over 聯邦飲料單: a striped awning, a menu board, a row of
// cups on the shelf, and the capybara minding the counter.
//
// All paint, no words — the title and subtitle are real text laid on the
// board by the caller, so they scale with Dynamic Type and get read out.

import { useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';
import { Spacing } from '../../constants/DesignSystem';
import { mix, withAlpha } from '../../constants/color';
import { useTheme } from '../../context/ThemeContext';
import { CapybaraShape, Sparkle } from '../cups/art/Glyphs';
import { categoryTint, teaPalette } from '../cups/art/palette';
import type { ReactNode } from 'react';

const VIEW = { width: 340, height: 196 } as const;
const STRIPES = 10;

export function MenuBoard({ children }: { children?: ReactNode }) {
  const { theme, isDark } = useTheme();
  const { width: screen } = useWindowDimensions();
  const width = Math.min(screen - Spacing.screenPadding * 2, 520);
  const height = (width * VIEW.height) / VIEW.width;
  const palette = useMemo(() => teaPalette(theme, isDark), [theme, isDark]);
  const shelfTints = useMemo(
    () =>
      (['food_treaty', 'cat_calories', 'soft_daily', 'useless_fact'] as const).map((category) =>
        teaPalette(theme, isDark, categoryTint(theme, category))
      ),
    [theme, isDark]
  );

  const stripeWidth = VIEW.width / STRIPES;
  const board = mix(theme.background.tertiary, theme.accent, isDark ? 0.12 : 0.08);
  // The awning's pale stripe; on a dark page the card colour would vanish.
  const stripe = isDark ? mix(theme.background.tertiary, theme.text.primary, 0.12) : theme.background.secondary;

  return (
    <View style={{ width, height }}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={width} height={height} viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}>
        {/* awning */}
        {Array.from({ length: STRIPES }, (_, index) => {
          const x = index * stripeWidth;
          const fill = index % 2 === 0 ? theme.accent : stripe;
          return (
            <Path
              key={index}
              d={`M${x},0 H${x + stripeWidth} V26 A${stripeWidth / 2},${stripeWidth / 2 - 4} 0 0 1 ${x},26 Z`}
              fill={fill}
            />
          );
        })}
        <Rect x={0} y={0} width={VIEW.width} height={4} fill={withAlpha(theme.text.primary, 0.08)} />

        {/* menu board */}
        <Rect
          x={14}
          y={46}
          width={228}
          height={112}
          rx={16}
          fill={board}
          stroke={withAlpha(theme.accent, 0.5)}
          strokeWidth={2}
        />
        <Sparkle x={228} y={60} size={5} color={palette.sparkle} />

        {/* shelf with four teas: 黑糖、焦糖、抹茶、蝶豆花 */}
        <Rect x={250} y={116} width={82} height={6} rx={3} fill={palette.counter} />
        {shelfTints.map((tint, index) => {
          const x = 256 + index * 19;
          return (
            <G key={index}>
              <Path d={`M${x},98 L${x + 14},98 L${x + 12.5},115 L${x + 1.5},115 Z`} fill={tint.tea} />
              <Rect x={x - 1} y={95.5} width={16} height={3} rx={1.5} fill={tint.lidRim} />
              <Circle cx={x + 5} cy={111.5} r={1.7} fill={tint.pearl} />
              <Circle cx={x + 9} cy={112.5} r={1.7} fill={tint.pearl} />
            </G>
          );
        })}

        {/* counter + shopkeeper */}
        <G transform="translate(236 124) scale(0.78)">
          <CapybaraShape palette={palette} />
        </G>
        <Rect x={0} y={178} width={VIEW.width} height={18} rx={6} fill={palette.counter} />
        <Rect x={0} y={178} width={VIEW.width} height={2} fill={palette.counterEdge} />
      </Svg>
      </View>

      {/* The board's text, placed over the board's rectangle. */}
      <View
        style={[
          styles.boardText,
          {
            left: (14 / VIEW.width) * width,
            top: (46 / VIEW.height) * height,
            width: (228 / VIEW.width) * width,
            height: (112 / VIEW.height) * height,
          },
        ]}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  boardText: {
    position: 'absolute',
    justifyContent: 'center',
    gap: Spacing.xxs,
    paddingHorizontal: Spacing.md,
  },
});
