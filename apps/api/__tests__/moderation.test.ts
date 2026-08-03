import { AUTO_HIDE_REPORT_THRESHOLD } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { recommend, type Candidate } from '../src/rank/recommend';
import {
  blockUser,
  countReporters,
  deleteBlocksInvolving,
  listBlockedIds,
  listBlocks,
  putReport,
  unblockUser,
} from '../src/storage/moderation';
import { createFakeBucket } from './fake-bucket';

const NOW = Date.parse('2026-08-03T09:00:00Z');
const POST = '08214300000000-abcdef01';

let bucket: ReturnType<typeof createFakeBucket>;

beforeEach(() => {
  bucket = createFakeBucket();
});

const report = (reporterId: string) =>
  putReport(bucket, {
    postId: POST,
    reporterId,
    reason: 'harassment',
    note: null,
    createdAt: NOW,
  });

describe('reports', () => {
  test('one person reporting many times still counts as one', async () => {
    await report('u_1');
    await report('u_1');
    await report('u_1');

    // This is the property the auto-hide threshold rests on: without it, one
    // determined person could pull down anything they disliked.
    expect(await countReporters(bucket, POST)).toBe(1);
  });

  test('distinct reporters accumulate', async () => {
    await report('u_1');
    await report('u_2');
    await report('u_3');
    expect(await countReporters(bucket, POST)).toBe(3);
  });

  test('the auto-hide threshold needs more than one person', () => {
    expect(AUTO_HIDE_REPORT_THRESHOLD).toBeGreaterThan(1);
  });

  test('reports on one post do not count towards another', async () => {
    await report('u_1');
    expect(await countReporters(bucket, '08214300000000-ffffffff')).toBe(0);
  });
});

describe('blocks', () => {
  test('blocking is idempotent', async () => {
    await blockUser(bucket, 'u_me', 'u_them', NOW);
    await blockUser(bucket, 'u_me', 'u_them', NOW);
    expect((await listBlockedIds(bucket, 'u_me')).size).toBe(1);
  });

  test('is one-directional — blocking them does not block me for them', async () => {
    await blockUser(bucket, 'u_me', 'u_them', NOW);
    expect(await listBlockedIds(bucket, 'u_them')).toEqual(new Set());
  });

  test('unblocking removes it', async () => {
    await blockUser(bucket, 'u_me', 'u_them', NOW);
    await unblockUser(bucket, 'u_me', 'u_them');
    expect((await listBlockedIds(bucket, 'u_me')).size).toBe(0);
  });

  test('the list is newest first', async () => {
    await blockUser(bucket, 'u_me', 'u_old', NOW);
    await blockUser(bucket, 'u_me', 'u_new', NOW + 1000);
    expect((await listBlocks(bucket, 'u_me')).map((b) => b.blockedId)).toEqual([
      'u_new',
      'u_old',
    ]);
  });

  test('deleting an account collects blocks in both directions', async () => {
    await blockUser(bucket, 'u_gone', 'u_a', NOW);
    await blockUser(bucket, 'u_b', 'u_gone', NOW);
    await blockUser(bucket, 'u_c', 'u_d', NOW);

    const keys = await deleteBlocksInvolving(bucket, 'u_gone');
    expect(keys).toHaveLength(2);
    expect(keys.some((key) => key.includes('u_c'))).toBe(false);
  });
});

describe('recommend with blocks', () => {
  const candidate = (id: string, authorId: string): Candidate => ({
    id,
    authorId,
    category: 'soft_daily',
    heat: 0,
    createdAt: NOW,
  });

  test('a blocked author never reaches the feed', () => {
    const ranked = recommend(
      [candidate('a', 'u_ok'), candidate('b', 'u_blocked')],
      {
        now: NOW,
        mode: 'normal',
        limit: 10,
        blockedAuthors: new Set(['u_blocked']),
      }
    );
    expect(ranked.map((r) => r.id)).toEqual(['a']);
  });

  test('blocking is applied server-side, so an empty result is a real empty result', () => {
    const ranked = recommend([candidate('b', 'u_blocked')], {
      now: NOW,
      mode: 'normal',
      limit: 10,
      blockedAuthors: new Set(['u_blocked']),
    });
    expect(ranked).toEqual([]);
  });

  test('no block set behaves exactly as before', () => {
    const window = [candidate('a', 'u_1'), candidate('b', 'u_2')];
    expect(recommend(window, { now: NOW, mode: 'normal', limit: 10 })).toHaveLength(2);
  });
});
