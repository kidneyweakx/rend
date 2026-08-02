import type { PostCategory } from '@repo/core';
import { describe, expect, test } from 'bun:test';
import { recommend, scoreCandidate } from '../src/rank/recommend';
import type { Candidate } from '../src/rank/recommend';

const NOW = Date.parse('2026-08-02T06:00:00Z');
const HOUR = 3_600_000;

function candidate(overrides: Partial<Candidate> & { id: string }): Candidate {
  return {
    category: 'soft_daily' as PostCategory,
    heat: 0,
    authorId: 'u_a',
    createdAt: NOW,
    ...overrides,
  };
}

describe('scoreCandidate', () => {
  test('a fresh calm post scores highest', () => {
    expect(scoreCandidate(candidate({ id: 'a' }), NOW)).toBeCloseTo(1, 5);
  });

  test('heat costs score', () => {
    const calm = scoreCandidate(candidate({ id: 'a', heat: 0 }), NOW);
    const hot = scoreCandidate(candidate({ id: 'b', heat: 1 }), NOW);
    expect(hot).toBeLessThan(calm);
  });

  test('freshness halves every six hours', () => {
    const fresh = scoreCandidate(candidate({ id: 'a' }), NOW);
    const older = scoreCandidate(candidate({ id: 'b', createdAt: NOW - 6 * HOUR }), NOW);
    expect(older).toBeCloseTo(fresh - 0.45 / 2, 5);
  });

  test('a post from the future is not scored above a brand new one', () => {
    const future = scoreCandidate(candidate({ id: 'a', createdAt: NOW + 10 * HOUR }), NOW);
    expect(future).toBeCloseTo(scoreCandidate(candidate({ id: 'b' }), NOW), 5);
  });
});

describe('recommend', () => {
  test('a calm post outranks a hot one posted at the same moment', () => {
    const ranked = recommend(
      [candidate({ id: 'hot', heat: 0.9 }), candidate({ id: 'calm', heat: 0 })],
      { now: NOW, mode: 'normal', limit: 2 }
    );
    expect(ranked.map((r) => r.id)).toEqual(['calm', 'hot']);
  });

  test('night snack mode serves food and drops everything else', () => {
    const ranked = recommend(
      [
        candidate({ id: 'cat', category: 'cat_calories' }),
        candidate({ id: 'food', category: 'food_treaty' }),
        candidate({ id: 'fact', category: 'useless_fact' }),
      ],
      { now: NOW, mode: 'night_snack', limit: 10 }
    );
    expect(ranked.map((r) => r.id)).toEqual(['food']);
  });

  test('never three posts of the same category in a row', () => {
    const cats = Array.from({ length: 6 }, (_, i) =>
      candidate({ id: `cat${i}`, category: 'cat_calories', authorId: `u_${i}` })
    );
    const food = Array.from({ length: 6 }, (_, i) =>
      candidate({ id: `food${i}`, category: 'food_treaty', authorId: `u_f${i}` })
    );

    const ranked = recommend([...cats, ...food], { now: NOW, mode: 'normal', limit: 8 });

    let run = 1;
    for (let i = 1; i < ranked.length; i += 1) {
      run = ranked[i]?.category === ranked[i - 1]?.category ? run + 1 : 1;
      expect(run).toBeLessThanOrEqual(2);
    }
  });

  test('still rotates categories when one person wrote everything', () => {
    const window = [
      ...Array.from({ length: 4 }, (_, i) =>
        candidate({ id: `daily${i}`, category: 'soft_daily' })
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        candidate({ id: `fact${i}`, category: 'useless_fact' })
      ),
    ];

    const ranked = recommend(window, { now: NOW, mode: 'normal', limit: 6 });

    let run = 1;
    for (let i = 1; i < ranked.length; i += 1) {
      run = ranked[i]?.category === ranked[i - 1]?.category ? run + 1 : 1;
      expect(run).toBeLessThanOrEqual(2);
    }
  });

  test('never two posts from the same author back to back', () => {
    const mine = Array.from({ length: 5 }, (_, i) =>
      candidate({ id: `mine${i}`, authorId: 'u_loud', category: 'cat_calories' })
    );
    const theirs = Array.from({ length: 5 }, (_, i) =>
      candidate({ id: `theirs${i}`, authorId: `u_${i}`, category: 'food_treaty' })
    );

    const ranked = recommend([...mine, ...theirs], { now: NOW, mode: 'normal', limit: 8 });

    for (let i = 1; i < ranked.length; i += 1) {
      expect(ranked[i]?.authorId).not.toBe(ranked[i - 1]?.authorId);
    }
  });

  test('excluded ids never come back on the next page', () => {
    const ranked = recommend([candidate({ id: 'seen' }), candidate({ id: 'fresh' })], {
      now: NOW,
      mode: 'normal',
      limit: 10,
      exclude: new Set(['seen']),
    });
    expect(ranked.map((r) => r.id)).toEqual(['fresh']);
  });

  test('an empty window ranks to an empty page rather than inventing filler', () => {
    expect(recommend([], { now: NOW, mode: 'normal', limit: 20 })).toEqual([]);
  });

  test('the same window ranks the same way twice — pages are reproducible', () => {
    const window = [
      candidate({ id: 'a', authorId: 'u1' }),
      candidate({ id: 'b', authorId: 'u2' }),
      candidate({ id: 'c', authorId: 'u3' }),
    ];
    const options = { now: NOW, mode: 'normal' as const, limit: 3 };
    expect(recommend(window, options)).toEqual(recommend(window, options));
  });

  test('returns at most the requested number of posts', () => {
    const window = Array.from({ length: 30 }, (_, i) =>
      candidate({ id: `p${i}`, authorId: `u${i}` })
    );
    expect(recommend(window, { now: NOW, mode: 'normal', limit: 7 })).toHaveLength(7);
  });
});
