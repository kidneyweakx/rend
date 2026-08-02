import { describe, expect, test } from 'bun:test';
import { adjustSaturation, isValidHex, mix, parseHex, toHex, withAlpha } from '../constants/color';

describe('parseHex', () => {
  test('parses three- and six-digit colours with optional hashes', () => {
    expect(parseHex('#AbC')).toEqual({ r: 170, g: 187, b: 204 });
    expect(parseHex('12ef90')).toEqual({ r: 18, g: 239, b: 144 });
  });

  test('ignores surrounding whitespace', () => {
    expect(parseHex('  #01020f  ')).toEqual({ r: 1, g: 2, b: 15 });
  });

  test('rejects malformed strings and alpha-bearing hex colours', () => {
    for (const input of ['', '#12', '#abcd', '#11223344', '#xyz', 'rgb(1, 2, 3)']) {
      expect(parseHex(input)).toBeNull();
    }
  });
});

describe('toHex', () => {
  test('rounds channels, clamps them to byte boundaries, and emits uppercase hex', () => {
    expect(toHex({ r: -20, g: 127.5, b: 300 })).toBe('#0080FF');
  });
});

describe('mix', () => {
  test('returns the endpoints and rounds a halfway mix to the nearest channel', () => {
    expect(mix('#000', '#fff', 0)).toBe('#000000');
    expect(mix('#000', '#fff', 0.5)).toBe('#808080');
    expect(mix('#000', '#fff', 1)).toBe('#FFFFFF');
  });

  test('clamps amounts outside the interpolation range', () => {
    expect(mix('#123456', '#ABCDEF', -1)).toBe('#123456');
    expect(mix('#123456', '#ABCDEF', 2)).toBe('#ABCDEF');
  });

  test('returns the original source string when either colour is invalid', () => {
    expect(mix('not-a-colour', '#FFFFFF', 0.5)).toBe('not-a-colour');
    expect(mix(' #abc ', 'not-a-colour', 0.5)).toBe(' #abc ');
  });
});

describe('withAlpha', () => {
  test('expands shorthand colours and rounds alpha to three decimal places', () => {
    expect(withAlpha('#abc', 0.45678)).toBe('rgba(170, 187, 204, 0.457)');
  });

  test('clamps alpha to the inclusive zero-to-one range', () => {
    expect(withAlpha('#123456', -1)).toBe('rgba(18, 52, 86, 0)');
    expect(withAlpha('#123456', 2)).toBe('rgba(18, 52, 86, 1)');
  });

  test('returns an invalid colour unchanged', () => {
    expect(withAlpha('transparent', 0.5)).toBe('transparent');
  });
});

describe('adjustSaturation', () => {
  test('factor zero produces the colour luma and factor one preserves the colour', () => {
    expect(adjustSaturation('#6699CC', 0)).toBe('#929292');
    expect(adjustSaturation('#6699CC', 1)).toBe('#6699CC');
  });

  test('factors above one saturate and clamp overflowing channels', () => {
    expect(adjustSaturation('#6699CC', 2)).toBe('#3AA0FF');
  });

  test('returns an invalid colour unchanged', () => {
    expect(adjustSaturation('currentColor', 0)).toBe('currentColor');
  });
});

describe('isValidHex', () => {
  test('recognizes only supported three- and six-digit hex forms', () => {
    expect(isValidHex('#abc')).toBe(true);
    expect(isValidHex('ABCDEF')).toBe(true);
    expect(isValidHex('#abcd')).toBe(false);
    expect(isValidHex('blue')).toBe(false);
  });
});
