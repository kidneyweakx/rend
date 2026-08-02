import { describe, expect, test } from 'bun:test';
import {
  HOT_THRESHOLD,
  WARM_THRESHOLD,
  analyzeHeat,
  hasFightSignal,
  visualDamping,
} from '../src/heat';

describe('analyzeHeat', () => {
  test('a calm post scores zero and carries no signals', () => {
    const report = analyzeHeat('這杯珍珠奶茶今天茶味滿剛好的');
    expect(report.score).toBe(0);
    expect(report.level).toBe('calm');
    expect(report.signals).toEqual([]);
  });

  test('the spec example is warm — softened and dimmed, but still publishable', () => {
    const report = analyzeHeat('這家店到底在排什麼？吃起來超難吃根本盤子！！！');
    expect(report.level).toBe('warm');
  });

  test('picking a fight with a person is hot — this is what 算了啦 is for', () => {
    const report = analyzeHeat('又是那些覺青在認知作戰，一群垃圾');
    expect(report.level).toBe('hot');
    expect(report.score).toBeGreaterThanOrEqual(HOT_THRESHOLD);
  });

  test('one fight word on its own is only warm — we soften, we do not block', () => {
    expect(analyzeHeat('這是認知作戰吧').level).toBe('warm');
  });

  test('every signal points at a substring that is really in the input', () => {
    const input = '這家店到底在排什麼？吃起來超難吃根本盤子！！！';
    for (const signal of analyzeHeat(input).signals) {
      expect(input).toContain(signal.match);
    }
  });

  test('longest hostile term wins — 超難吃 does not also fire 難吃', () => {
    const matches = analyzeHeat('超難吃')
      .signals.filter((s) => s.kind === 'hostility')
      .map((s) => s.match);
    expect(matches).toEqual(['超難吃']);
  });

  test('politics and gender vocabulary each fire their own kind', () => {
    expect(analyzeHeat('又在講認知作戰').signals.some((s) => s.kind === 'politics')).toBe(true);
    expect(analyzeHeat('男人都這樣').signals.some((s) => s.kind === 'gender')).toBe(true);
  });

  test('emotional blackmail is detected by shape, not by a single word', () => {
    const report = analyzeHeat('你要是真的在乎我就不會這樣');
    expect(report.signals.some((s) => s.kind === 'guilt')).toBe(true);
  });

  test('a single exclamation mark is allowed; two or more is a signal', () => {
    expect(analyzeHeat('好耶!').signals.some((s) => s.kind === 'exclamation')).toBe(false);
    expect(analyzeHeat('好耶!!').signals.some((s) => s.kind === 'exclamation')).toBe(true);
  });

  test('hedging words are absolutes, not hostility, and stay under the warm line', () => {
    const report = analyzeHeat('這家一定好吃');
    expect(report.signals.map((s) => s.kind)).toEqual(['absolutes']);
    expect(report.score).toBeLessThan(WARM_THRESHOLD);
  });

  test('repeating the same signal has diminishing returns and stays bounded', () => {
    const many = analyzeHeat('垃圾'.repeat(20));
    expect(many.score).toBeLessThanOrEqual(1);
    expect(many.score).toBeGreaterThan(analyzeHeat('垃圾').score);
  });

  test('innocent words containing a term fragment are not flagged', () => {
    expect(analyzeHeat('去超商買個東西超過五百塊').signals).toEqual([]);
  });
});

describe('hasFightSignal', () => {
  test('is true for the three kinds that mean a fight with a person', () => {
    expect(hasFightSignal(analyzeHeat('這是認知作戰吧'))).toBe(true);
    expect(hasFightSignal(analyzeHeat('男人都這樣'))).toBe(true);
    expect(hasFightSignal(analyzeHeat('你要是真的在乎我就不會這樣'))).toBe(true);
  });

  test('fires well below the hot threshold — one term is enough', () => {
    const report = analyzeHeat('這是認知作戰吧');
    expect(report.level).toBe('warm');
    expect(hasFightSignal(report)).toBe(true);
  });

  test('is false for rudeness that is not aimed at anyone', () => {
    expect(hasFightSignal(analyzeHeat('這家店超難吃！！！'))).toBe(false);
  });

  test('is false for a calm post', () => {
    expect(hasFightSignal(analyzeHeat('便當裡的茄子今天很軟爛'))).toBe(false);
  });
});

describe('visualDamping', () => {
  test('a calm post is rendered untouched', () => {
    expect(visualDamping(0)).toEqual({ opacity: 1, fontScale: 1 });
  });

  test('the hottest post is dimmed and shrunk but still legible', () => {
    expect(visualDamping(1)).toEqual({ opacity: 0.55, fontScale: 0.82 });
  });

  test('out-of-range scores are clamped', () => {
    expect(visualDamping(-3)).toEqual(visualDamping(0));
    expect(visualDamping(9)).toEqual(visualDamping(1));
  });
});
