import { describe, expect, test } from 'bun:test';
import {
  ON_DARK,
  ON_LIGHT,
  contrastRatio,
  readableTextOn,
  relativeLuminance,
} from '../components/themed/contrast';

describe('relativeLuminance', () => {
  test('uses the WCAG endpoints for black and white', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#FFFFFF')).toBe(1);
  });

  test('accepts shorthand, an omitted hash, surrounding whitespace, and mixed case', () => {
    expect(relativeLuminance(' AbC ')).toBeCloseTo(relativeLuminance('#AABBCC'), 12);
  });

  test('treats unparseable colours as black', () => {
    for (const input of ['', '#12', '#GGGGGG', '#12345678', 'rgb(0, 0, 0)']) {
      expect(relativeLuminance(input)).toBe(0);
    }
  });
});

describe('contrastRatio', () => {
  test('black and white have the maximum contrast ratio', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBe(21);
  });

  test('is independent of foreground order and returns one for identical colours', () => {
    expect(contrastRatio('#336699', '#EEEEEE')).toBe(contrastRatio('#EEEEEE', '#336699'));
    expect(contrastRatio('#336699', '#336699')).toBe(1);
  });
});

describe('readableTextOn', () => {
  test('prefers white on dark backgrounds and near-black on pale backgrounds', () => {
    expect(readableTextOn('#000000')).toBe(ON_DARK);
    expect(readableTextOn('#FFFFFF')).toBe(ON_LIGHT);
  });

  test('switches at the AA-large threshold between adjacent grayscale values', () => {
    expect(contrastRatio('#949494', ON_DARK)).toBeGreaterThanOrEqual(3);
    expect(readableTextOn('#949494')).toBe(ON_DARK);

    expect(contrastRatio('#959595', ON_DARK)).toBeLessThan(3);
    expect(readableTextOn('#959595')).toBe(ON_LIGHT);
  });
});
