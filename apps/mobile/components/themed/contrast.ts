// Foreground legibility on a coloured fill.
//
// xrend lets the user pick any accent they like, including very pale ones. White
// text on a pale accent is the classic "where did the button label go" bug, so
// nothing hardcodes a label colour: `ThemedButton` and anything else drawing on
// top of an accent calls `readableTextOn()`.

const HEX_RE = /^#([0-9a-fA-F]{6})$/;

function expandHex(input: string): string | null {
  if (!input) return null;
  let s = input.trim();
  if (!s.startsWith('#')) s = `#${s}`;
  if (s.length === 4) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return HEX_RE.test(s) ? s.toUpperCase() : null;
}

function srgbChannel(channel: number): number {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const expanded = expandHex(hex);
  if (!expanded) return 0;
  const value = Number.parseInt(expanded.slice(1), 16);
  const r = srgbChannel((value >> 16) & 0xff);
  const g = srgbChannel((value >> 8) & 0xff);
  const b = srgbChannel(value & 0xff);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** The two universal foregrounds. These are the only hardcoded hex in the app. */
export const ON_DARK = '#FFFFFF';
export const ON_LIGHT = '#241C15';

// Button labels are bold titleMedium/titleLarge, which WCAG counts as large
// text — 3:1 is the floor, not 4.5:1.
const AA_LARGE_RATIO = 3;

/**
 * Pick white or near-black for text sitting on `background`.
 *
 * Prefers white (it is the look we want) and only flips when white would drop
 * below WCAG AA-large.
 */
export function readableTextOn(background: string): string {
  return contrastRatio(background, ON_DARK) >= AA_LARGE_RATIO ? ON_DARK : ON_LIGHT;
}
