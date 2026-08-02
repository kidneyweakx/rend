// Pure colour maths. Used by ThemeContext to derive a palette from one accent —
// so a custom accent the user picked behaves exactly like a built-in one.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

const HEX_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function parseHex(input: string): Rgb | null {
  const match = HEX_RE.exec(input.trim());
  if (!match?.[1]) return null;
  const body =
    match[1].length === 3
      ? match[1]
          .split('')
          .map((char) => char + char)
          .join('')
      : match[1];
  const value = Number.parseInt(body, 16);
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function toHex({ r, g, b }: Rgb): string {
  const hex = (clampChannel(r) << 16) | (clampChannel(g) << 8) | clampChannel(b);
  return `#${hex.toString(16).padStart(6, '0').toUpperCase()}`;
}

/** `amount` 0 → `from`, 1 → `to`. Returns `from` unchanged if either is unparseable. */
export function mix(from: string, to: string, amount: number): string {
  const a = parseHex(from);
  const b = parseHex(to);
  if (!a || !b) return from;
  const t = Math.max(0, Math.min(1, amount));
  return toHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  });
}

export function withAlpha(hex: string, alpha: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.round(a * 1000) / 1000})`;
}

/** `factor` < 1 desaturates, > 1 saturates. Drives the softness/tint knob. */
export function adjustSaturation(hex: string, factor: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  // Rec. 709 luma — keeps perceived brightness while pulling colour in or out.
  const luma = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
  return toHex({
    r: luma + (rgb.r - luma) * factor,
    g: luma + (rgb.g - luma) * factor,
    b: luma + (rgb.b - luma) * factor,
  });
}

export function isValidHex(input: string): boolean {
  return parseHex(input) !== null;
}
