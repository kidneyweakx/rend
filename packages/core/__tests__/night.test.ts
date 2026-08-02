import { describe, expect, test } from 'bun:test';
import { allowedCategoriesAt } from '../src/categories';
import { feedModeAt, hourInZone, isNightSnackTime } from '../src/night';

/** 2026-08-02 15:00 UTC == 23:00 Asia/Taipei (UTC+8, no DST). */
const at = (utcIso: string) => new Date(utcIso);

describe('isNightSnackTime', () => {
  test('23:00 Taipei is night snack time', () => {
    expect(hourInZone(at('2026-08-02T15:00:00Z'))).toBe(23);
    expect(isNightSnackTime(at('2026-08-02T15:00:00Z'))).toBe(true);
  });

  test('midnight and 03:59 Taipei are still night snack time', () => {
    expect(isNightSnackTime(at('2026-08-02T16:00:00Z'))).toBe(true);
    expect(isNightSnackTime(at('2026-08-02T19:59:00Z'))).toBe(true);
  });

  test('04:00 Taipei is morning again', () => {
    expect(hourInZone(at('2026-08-02T20:00:00Z'))).toBe(4);
    expect(isNightSnackTime(at('2026-08-02T20:00:00Z'))).toBe(false);
  });

  test('a normal afternoon is not night snack time', () => {
    expect(isNightSnackTime(at('2026-08-02T06:00:00Z'))).toBe(false);
    expect(feedModeAt(at('2026-08-02T06:00:00Z'))).toBe('normal');
  });

  test('an unknown timezone falls back to UTC instead of throwing', () => {
    expect(() => hourInZone(at('2026-08-02T15:00:00Z'), 'Mars/Olympus')).not.toThrow();
  });
});

describe('allowedCategoriesAt', () => {
  test('night snack mode serves food and nothing else', () => {
    expect(allowedCategoriesAt(true)).toEqual(['food_treaty']);
  });

  test('daytime serves everything', () => {
    expect(allowedCategoriesAt(false)).toHaveLength(4);
  });
});
