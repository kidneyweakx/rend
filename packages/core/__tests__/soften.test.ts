import { describe, expect, test } from 'bun:test';
import { CALM_KAOMOJI, CALM_MARK, SOFT_TAIL } from '../src/lexicon';
import { soften, wasSoftened } from '../src/soften';

describe('soften', () => {
  test('leaves a calm post exactly as written', () => {
    const input = '便當裡的茄子今天很軟爛';
    const result = soften(input);
    expect(result.text).toBe(input);
    expect(wasSoftened(result)).toBe(false);
  });

  test('the spec example comes out cooler than it went in', () => {
    const result = soften('這家店到底在排什麼？吃起來超難吃根本盤子！！！');
    expect(result.text).toContain('可能不太合我胃口');
    expect(result.text).not.toContain('超難吃');
    expect(result.text).not.toContain('！！！');
    expect(result.residualHeat.score).toBeLessThan(result.heat.score);
  });

  test('runs of two or three marks become 「～」', () => {
    expect(soften('好棒!!').text).toContain(CALM_MARK);
  });

  test('a four-mark meltdown gets the kaomoji instead', () => {
    expect(soften('好棒！！！！').text).toContain(CALM_KAOMOJI);
  });

  test('a single exclamation mark survives — only runs are limited', () => {
    expect(soften('好耶!').text).toBe('好耶!');
  });

  test('every change reports the exact text it removed and what replaced it', () => {
    const result = soften('這家超難吃');
    const change = result.changes.find((c) => c.reason === 'hostility');
    expect(change).toEqual({ from: '超難吃', to: '可能不太合我胃口', reason: 'hostility' });
  });

  test('the soft tail is appended once, not stacked', () => {
    const once = soften('垃圾垃圾垃圾').text;
    expect(once.split(SOFT_TAIL)).toHaveLength(2);
    expect(soften(once).text).toBe(once);
  });

  test('a replacement is never re-softened by a later rule', () => {
    // 「到底」→「就」 must not then be scanned again as part of its own output.
    const result = soften('到底到底到底');
    expect(result.text.startsWith('就就就')).toBe(true);
  });

  test('the result is identical every time — the compose preview cannot lie', () => {
    const input = '你要是真的在乎我就不會這樣！！！';
    expect(soften(input)).toEqual(soften(input));
  });

  test('reports the rules engine, never a model it did not call', () => {
    expect(soften('垃圾').engine).toBe('rules');
  });

  test('keeps the original text for the long-press-to-see-原文 affordance', () => {
    const input = '超難吃';
    expect(soften(input).original).toBe(input);
  });
});
