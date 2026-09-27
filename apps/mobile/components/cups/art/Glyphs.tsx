// Small drawings shared by the cup, the recipe controls and the menu.
//
// Each one is a picture of a word that is always printed next to it: a sugar
// cube never *is* 半糖, it decorates the button that says 半糖. Colour and size
// are secondary cues (spec §17) — nothing here is the only way a value is told.

import type { IceLevel, SweetnessLevel as Sweetness, ToppingKind, ToppingStrength } from '@repo/core';
import Svg, { Circle, Ellipse, G, Line, Path, Rect } from 'react-native-svg';
import { withAlpha } from '../../../constants/color';
import type { TeaPalette } from './palette';

export const STRENGTH_RADIUS: Record<ToppingStrength, number> = {
  light: 10,
  normal: 12.5,
  extra: 15,
};

/**
 * The three kinds of 加料, as three real toppings:
 * 珍珠 for a theme, 布丁 for a person, 椰果 for a text shape.
 */
export function ToppingShape({
  kind,
  cx,
  cy,
  r,
  palette,
}: {
  kind: ToppingKind;
  cx: number;
  cy: number;
  r: number;
  palette: TeaPalette;
}) {
  if (kind === 'person') {
    // 布丁: a squat trapezoid with a caramel cap.
    const top = cy - r * 0.85;
    const bottom = cy + r * 0.85;
    const topHalf = r * 0.7;
    const bottomHalf = r;
    return (
      <G>
        <Path
          d={`M${cx - topHalf},${top} L${cx + topHalf},${top} L${cx + bottomHalf},${bottom - 3} Q${cx + bottomHalf},${bottom} ${cx + bottomHalf - 3},${bottom} L${cx - bottomHalf + 3},${bottom} Q${cx - bottomHalf},${bottom} ${cx - bottomHalf},${bottom - 3} Z`}
          fill={palette.pudding}
        />
        <Path
          d={`M${cx - topHalf},${top} L${cx + topHalf},${top} L${cx + topHalf + 1.5},${top + r * 0.45} Q${cx},${top + r * 0.62} ${cx - topHalf - 1.5},${top + r * 0.45} Z`}
          fill={palette.puddingTop}
        />
        <Ellipse cx={cx - topHalf * 0.35} cy={top + r * 0.2} rx={r * 0.18} ry={r * 0.08} fill={palette.pearlShine} />
      </G>
    );
  }
  if (kind === 'format') {
    // 椰果: a translucent rounded cube.
    const size = r * 1.7;
    return (
      <G>
        <Rect
          x={cx - size / 2}
          y={cy - size / 2}
          width={size}
          height={size}
          rx={size * 0.24}
          fill={palette.jelly}
          stroke={palette.jellyEdge}
          strokeWidth={1.2}
          transform={`rotate(-8 ${cx} ${cy})`}
        />
        <Line
          x1={cx - size * 0.22}
          y1={cy - size * 0.24}
          x2={cx + size * 0.05}
          y2={cy - size * 0.28}
          stroke={palette.pearlShine}
          strokeWidth={2}
          strokeLinecap="round"
        />
      </G>
    );
  }
  // 珍珠.
  return (
    <G>
      <Circle cx={cx} cy={cy} r={r} fill={palette.pearl} />
      <Ellipse cx={cx - r * 0.35} cy={cy - r * 0.4} rx={r * 0.3} ry={r * 0.18} fill={palette.pearlShine} />
    </G>
  );
}

export function ToppingIcon({
  kind,
  size = 22,
  palette,
}: {
  kind: ToppingKind;
  size?: number;
  palette: TeaPalette;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <ToppingShape kind={kind} cx={12} cy={12.5} r={9} palette={palette} />
    </Svg>
  );
}

const SWEETNESS_CUBES: Record<Sweetness, number> = { 0: 0, 25: 1, 50: 2, 75: 3, 100: 4 };

/** 甜度: that many sugar cubes; 無糖 is an empty saucer. */
export function SugarGlyph({
  level,
  color,
  muted,
}: {
  level: Sweetness;
  color: string;
  muted: string;
}) {
  const cubes = SWEETNESS_CUBES[level];
  const positions = [
    [7, 11],
    [17, 11],
    [12, 3],
    [22, 3],
  ] as const;
  return (
    <Svg width={34} height={22} viewBox="0 0 34 22">
      <Ellipse cx={17} cy={19} rx={15} ry={2.6} fill={withAlpha(muted, 0.5)} />
      {positions.slice(0, cubes).map(([x, y], index) => (
        <G key={index}>
          <Rect x={x} y={y} width={8} height={8} rx={1.8} fill={color} />
          <Line x1={x + 2} y1={y + 2.2} x2={x + 5} y2={y + 2.2} stroke={withAlpha(muted, 0.6)} strokeWidth={1} />
        </G>
      ))}
    </Svg>
  );
}

const ICE_CUBES: Record<IceLevel, number> = { extra: 4, normal: 3, less: 1, none: 0 };

/** 冰量: that many cubes in a little glass; 去冰 is a glass with a ripple. */
export function IceGlyph({ level, color, muted }: { level: IceLevel; color: string; muted: string }) {
  const cubes = ICE_CUBES[level];
  const positions = [
    [9, 11, -10],
    [18, 12, 12],
    [13, 4, 4],
    [21, 4, -6],
  ] as const;
  return (
    <Svg width={34} height={22} viewBox="0 0 34 22">
      <Path d="M5,2 L29,2 L27,20 Q27,21 26,21 L8,21 Q7,21 7,20 Z" fill="none" stroke={muted} strokeWidth={1.3} />
      {cubes === 0 ? (
        <Path d="M10,14 Q14,11 17,14 T24,14" fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" />
      ) : null}
      {positions.slice(0, cubes).map(([x, y, rotate], index) => (
        <Rect
          key={index}
          x={x}
          y={y}
          width={7}
          height={7}
          rx={1.6}
          fill={withAlpha(color, 0.35)}
          stroke={color}
          strokeWidth={1.1}
          transform={`rotate(${rotate} ${x + 3.5} ${y + 3.5})`}
        />
      ))}
    </Svg>
  );
}

/** A small sealed cup, for switchers and menu lines. */
export function MiniCup({
  palette,
  size = 28,
  pearls = 3,
}: {
  palette: TeaPalette;
  size?: number;
  pearls?: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 28 28">
      <Line x1={18} y1={1} x2={14.5} y2={20} stroke={palette.straw} strokeWidth={2.6} strokeLinecap="round" />
      <Path d="M6,8 L22,8 L20.3,25 Q20.2,26.5 18.8,26.5 L9.2,26.5 Q7.8,26.5 7.7,25 Z" fill={palette.tea} />
      <Path d="M6,8 L22,8 L21.5,12 Q14,10.5 6.5,12 Z" fill={palette.milk} />
      {Array.from({ length: Math.max(0, Math.min(4, pearls)) }, (_, index) => (
        <Circle key={index} cx={10.5 + index * 2.4 + (index % 2) * 0.6} cy={index % 2 ? 21.5 : 23.6} r={1.9} fill={palette.pearl} />
      ))}
      <Rect x={4.8} y={6.3} width={18.4} height={2.8} rx={1.4} fill={palette.lidRim} />
      <Path d="M6,8 L22,8 L20.3,25 Q20.2,26.5 18.8,26.5 L9.2,26.5 Q7.8,26.5 7.7,25 Z" fill="none" stroke={palette.cupStroke} strokeWidth={1} />
    </Svg>
  );
}

/**
 * 水豚店長. A loaf with a blunt brick of a snout and a yuzu on its head, eyes
 * shut because it is not in a hurry — which is the entire brand. Drawn facing
 * right, toward whatever it is standing next to.
 */
export function CapybaraShape({ palette }: { palette: TeaPalette }) {
  return (
    <G>
      {/* legs */}
      <Rect x={20} y={70} width={13} height={14} rx={5} fill={palette.capyFurDeep} />
      <Rect x={60} y={70} width={13} height={14} rx={5} fill={palette.capyFurDeep} />
      {/* body — one continuous loaf */}
      <Rect x={6} y={34} width={82} height={46} rx={23} fill={palette.capyFur} />
      {/* ear */}
      <Ellipse cx={69} cy={21} rx={5.5} ry={4.5} fill={palette.capyFurDeep} />
      {/* head + brick snout */}
      <Rect x={58} y={20} width={42} height={34} rx={14} fill={palette.capyFur} />
      <Rect x={84} y={27} width={26} height={27} rx={10} fill={palette.capyFur} />
      {/* contented, closed eye */}
      <Path d="M76,34 Q80.5,37.5 85,34" fill="none" stroke={palette.capyInk} strokeWidth={2} strokeLinecap="round" />
      {/* nostril + mouth */}
      <Ellipse cx={104} cy={35} rx={1.6} ry={2.4} fill={palette.capyInk} />
      <Path d="M99,46 Q103,48 107,45.5" fill="none" stroke={palette.capyInk} strokeWidth={1.4} strokeLinecap="round" />
      {/* blush */}
      <Ellipse cx={90} cy={43} rx={4.5} ry={2.6} fill={withAlpha(palette.straw, 0.35)} />
      {/* 柚子 */}
      <Circle cx={76} cy={12} r={9} fill={palette.yuzu} />
      <Ellipse cx={73} cy={9} rx={2.4} ry={1.5} fill={palette.pearlShine} />
      <Path d="M77,3.5 Q82,-1 86,3 Q81,5.5 77,3.5 Z" fill={palette.yuzuLeaf} />
    </G>
  );
}

export function CapybaraIcon({ palette, width = 64 }: { palette: TeaPalette; width?: number }) {
  return (
    <Svg width={width} height={(width * 86) / 114} viewBox="0 -2 114 86">
      <CapybaraShape palette={palette} />
    </Svg>
  );
}

/** A four-point twinkle. */
export function Sparkle({ x, y, size, color }: { x: number; y: number; size: number; color: string }) {
  const s = size;
  return (
    <Path
      d={`M${x},${y - s} Q${x + s * 0.18},${y - s * 0.18} ${x + s},${y} Q${x + s * 0.18},${y + s * 0.18} ${x},${y + s} Q${x - s * 0.18},${y + s * 0.18} ${x - s},${y} Q${x - s * 0.18},${y - s * 0.18} ${x},${y - s} Z`}
      fill={color}
    />
  );
}
