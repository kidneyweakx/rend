import { describe, expect, test } from 'bun:test';
import { relativeTime } from '../libs/format';
import { translate } from '../libs/i18n/engine';
import type { TFunction } from '../libs/i18n';

const NOW = Date.parse('2026-08-02T12:00:00.000Z');
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

const english: TFunction = (key, values) => translate('en', key, values);

function formatElapsed(elapsed: number): string {
  return relativeTime(english, NOW - elapsed, NOW);
}

describe('relativeTime', () => {
  test('formats zero through the final millisecond of the first minute as just now', () => {
    expect(formatElapsed(0)).toBe('just now');
    expect(formatElapsed(1 * SECOND)).toBe('just now');
    expect(formatElapsed(1 * MINUTE - 1)).toBe('just now');
  });

  test('floors elapsed minutes and changes unit at the exact hour boundary', () => {
    expect(formatElapsed(1 * MINUTE)).toBe('1m ago');
    expect(formatElapsed(2 * MINUTE - 1)).toBe('1m ago');
    expect(formatElapsed(2 * MINUTE)).toBe('2m ago');
    expect(formatElapsed(1 * HOUR - 1)).toBe('59m ago');
    expect(formatElapsed(1 * HOUR)).toBe('1h ago');
  });

  test('floors elapsed hours and changes unit at the exact day boundary', () => {
    expect(formatElapsed(2 * HOUR - 1)).toBe('1h ago');
    expect(formatElapsed(2 * HOUR)).toBe('2h ago');
    expect(formatElapsed(1 * DAY - 1)).toBe('23h ago');
    expect(formatElapsed(1 * DAY)).toBe('1d ago');
  });

  test('continues counting whole days at the exact week boundary', () => {
    expect(formatElapsed(WEEK - 1)).toBe('6d ago');
    expect(formatElapsed(WEEK)).toBe('7d ago');
  });

  test('continues counting whole days at the exact 30-day month boundary', () => {
    expect(formatElapsed(MONTH - 1)).toBe('29d ago');
    expect(formatElapsed(MONTH)).toBe('30d ago');
  });

  test('continues counting whole days at the exact 365-day year boundary', () => {
    expect(formatElapsed(YEAR - 1)).toBe('364d ago');
    expect(formatElapsed(YEAR)).toBe('365d ago');
  });

  test('clamps future timestamps to just now', () => {
    expect(relativeTime(english, NOW + SECOND, NOW)).toBe('just now');
    expect(relativeTime(english, NOW + YEAR, NOW)).toBe('just now');
  });
});
