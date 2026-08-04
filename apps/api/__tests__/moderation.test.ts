import { AUTO_HIDE_REPORT_THRESHOLD, analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { createPostId, listCandidates, putPost } from '../src/storage/posts';
import {
  blockUser,
  countReporters,
  deleteBlocksInvolving,
  listBlockedIds,
  listBlocks,
  putReport,
  unblockUser,
} from '../src/storage/moderation';
import { createFakeStore } from './fake-d1';

const NOW = Date.parse('2026-08-03T09:00:00Z');
const POST = '08214300000000-abcdef01';

let store: ReturnType<typeof createFakeStore>;

beforeEach(() => {
  store = createFakeStore();
});

const report = (reporterId: string) =>
  putReport(store, {
    postId: POST,
    reporterId,
    reason: 'harassment',
    note: null,
    createdAt: NOW,
  });

describe('reports', () => {
  beforeEach(async () => {
    const text = '便當裡的茄子今天很軟爛';
    await putPost(store, {
      id: POST,
      authorId: 'u_author',
      text,
      originalText: null,
      category: 'soft_daily',
      heat: analyzeHeat(text),
      softenedBy: 'none',
      createdAt: NOW,
      topics: [],
      remote: null,
    });
  });

  test('one person reporting many times still counts as one', async () => {
    await report('u_1');
    await report('u_1');
    await report('u_1');

    // This is the property the auto-hide threshold rests on: without it, one
    // determined person could pull down anything they disliked.
    expect(await countReporters(store, POST)).toBe(1);
  });

  test('distinct reporters accumulate', async () => {
    await report('u_1');
    await report('u_2');
    await report('u_3');
    expect(await countReporters(store, POST)).toBe(3);
  });

  test('the auto-hide threshold needs more than one person', () => {
    expect(AUTO_HIDE_REPORT_THRESHOLD).toBeGreaterThan(1);
  });

  test('reports on one post do not count towards another', async () => {
    await report('u_1');
    expect(await countReporters(store, '08214300000000-ffffffff')).toBe(0);
  });
});

describe('blocks', () => {
  test('blocking is idempotent', async () => {
    await blockUser(store, 'u_me', 'u_them', NOW);
    await blockUser(store, 'u_me', 'u_them', NOW);
    expect((await listBlockedIds(store, 'u_me')).size).toBe(1);
  });

  test('is one-directional — blocking them does not block me for them', async () => {
    await blockUser(store, 'u_me', 'u_them', NOW);
    expect(await listBlockedIds(store, 'u_them')).toEqual(new Set());
  });

  test('unblocking removes it', async () => {
    await blockUser(store, 'u_me', 'u_them', NOW);
    await unblockUser(store, 'u_me', 'u_them');
    expect((await listBlockedIds(store, 'u_me')).size).toBe(0);
  });

  test('the list is newest first', async () => {
    await blockUser(store, 'u_me', 'u_old', NOW);
    await blockUser(store, 'u_me', 'u_new', NOW + 1000);
    expect((await listBlocks(store, 'u_me')).map((b) => b.blockedId)).toEqual([
      'u_new',
      'u_old',
    ]);
  });

  test('deleting an account clears blocks in both directions', async () => {
    await blockUser(store, 'u_gone', 'u_a', NOW);
    await blockUser(store, 'u_b', 'u_gone', NOW);
    await blockUser(store, 'u_c', 'u_d', NOW);

    expect(await deleteBlocksInvolving(store, 'u_gone')).toBe(2);
    // Somebody else's block is not collateral.
    expect(await listBlockedIds(store, 'u_c')).toEqual(new Set(['u_d']));
  });
});

describe('blocking, where it is actually enforced', () => {
  // Not in the ranker any more. Reading the viewer's block list used to cost an
  // R2 `list()` per request, so the set was loaded and handed to `recommend()`;
  // it is a subquery on the candidate scan now, which means a blocked author's
  // posts are never candidates at all. Same guarantee — a block stops content
  // being *served*, not just displayed — one query earlier.
  const write = (authorId: string, createdAt: number) =>
    putPost(store, {
      id: createPostId(createdAt),
      authorId,
      text: '便當裡的茄子今天很軟爛',
      originalText: null,
      category: 'soft_daily',
      heat: analyzeHeat('便當裡的茄子今天很軟爛'),
      softenedBy: 'none',
      createdAt,
      topics: [],
      remote: null,
    });

  test('a blocked author never becomes a candidate', async () => {
    await write('u_ok', NOW);
    await write('u_blocked', NOW - 1000);
    await blockUser(store, 'u_me', 'u_blocked', NOW);

    const window = await listCandidates(store, 10, undefined, { viewerId: 'u_me' });

    expect(window.candidates.map((c) => c.authorId)).toEqual(['u_ok']);
  });

  test('an all-blocked window is a real empty result, not a short page', async () => {
    await write('u_blocked', NOW);
    await blockUser(store, 'u_me', 'u_blocked', NOW);

    expect((await listCandidates(store, 10, undefined, { viewerId: 'u_me' })).candidates).toEqual(
      []
    );
  });

  test('somebody else\u2019s block does not apply to me', async () => {
    await write('u_blocked', NOW);
    await blockUser(store, 'u_someone', 'u_blocked', NOW);

    expect(
      (await listCandidates(store, 10, undefined, { viewerId: 'u_me' })).candidates
    ).toHaveLength(1);
  });

  test('a guest is blocked by nobody', async () => {
    await write('u_blocked', NOW);
    await blockUser(store, 'u_me', 'u_blocked', NOW);

    expect((await listCandidates(store, 10)).candidates).toHaveLength(1);
  });
});
