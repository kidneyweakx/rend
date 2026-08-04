import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import {
  backfillLegacyAccounts,
  backfillLegacyPostPage,
  backfillLegacyReactions,
} from '../src/migrations/legacy-r2';
import { getPost, listCandidates, type StoredPost } from '../src/storage/posts';
import { listBlockedIds } from '../src/storage/moderation';
import { listFollowers } from '../src/storage/fediverse';
import { getUser } from '../src/storage/users';
import { readTopicDirectory } from '../src/storage/topics';
import { createFakeStore } from './fake-d1';

const NOW = Date.parse('2026-08-04T06:00:00Z');

let store: ReturnType<typeof createFakeStore>;

function archived(id: string, overrides: Partial<StoredPost> = {}): StoredPost {
  const text = '路邊的貓今天也很軟爛';
  return {
    id,
    authorId: 'remote:@someone@klog.tw',
    text,
    originalText: text,
    category: 'cat_calories',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt: NOW,
    topics: ['貓', '日常'],
    remote: {
      objectId: `https://klog.tw/objects/${id}`,
      handle: '@someone@klog.tw',
      host: 'klog.tw',
      url: `https://klog.tw/@someone/${id}`,
    },
    ...overrides,
  };
}

async function putLegacy(post: StoredPost): Promise<void> {
  await store.bucket.put(`posts/${post.id}.json`, JSON.stringify(post), {
    customMetadata: { a: post.authorId, legacy: 'keep-me' },
  });
}

beforeEach(() => {
  store = createFakeStore();
});

describe('legacy R2 post backfill', () => {
  test('is cursor-paged, idempotent, and never rewrites the archive', async () => {
    const newer = archived('08214176800000-11111111');
    const older = archived('08214176801000-22222222', { createdAt: NOW - 1000 });
    await putLegacy(newer);
    await putLegacy(older);

    const first = await backfillLegacyPostPage(store, undefined, 1);
    expect(first).toMatchObject({ indexed: 1, skipped: [] });
    expect(first.nextCursor).not.toBeNull();
    expect((await listCandidates(store, 10)).candidates).toHaveLength(1);

    const second = await backfillLegacyPostPage(store, first.nextCursor ?? undefined, 1);
    expect(second).toMatchObject({ indexed: 1, skipped: [], nextCursor: null });
    expect((await listCandidates(store, 10)).candidates.map((post) => post.id)).toEqual([
      newer.id,
      older.id,
    ]);

    // Re-running from the beginning replaces the same rows/topic links rather
    // than duplicating either side.
    await backfillLegacyPostPage(store, undefined, 100);
    expect((await readTopicDirectory(store)).summaries.find((topic) => topic.name === '貓'))
      .toMatchObject({ postCount: 2 });

    // Backfill indexes what is already archived. Re-putting the body would
    // discard metadata the still-live legacy Worker needs before cutover.
    expect((await store.bucket.head(`posts/${newer.id}.json`))?.customMetadata).toEqual({
      a: newer.authorId,
      legacy: 'keep-me',
    });
  });

  test('skips a malformed or mismatched body instead of inventing a row', async () => {
    await store.bucket.put('posts/08214176800000-11111111.json', JSON.stringify({ nope: true }));
    await store.bucket.put(
      'posts/08214176801000-22222222.json',
      JSON.stringify(archived('08214176802000-33333333'))
    );

    const result = await backfillLegacyPostPage(store, undefined, 100);

    expect(result.indexed).toBe(0);
    expect(result.skipped).toHaveLength(2);
    expect(await getPost(store, '08214176800000-11111111')).toBeNull();
    expect(await getPost(store, '08214176801000-22222222')).toBeNull();
  });
});

describe('the accounts pass', () => {
  // The half whose absence is not merely visible: an account with no row cannot
  // sign in, and a block that did not survive is a block silently lifted.
  async function putLegacyAccounts(): Promise<void> {
    await store.bucket.put(
      'users/u_a.json',
      JSON.stringify({ id: 'u_a', createdAt: NOW, tokenEpoch: 3, violentMode: true })
    );
    // Written before either column existed — the shape a real production record
    // actually has.
    await store.bucket.put('users/u_b.json', JSON.stringify({ id: 'u_b', createdAt: NOW }));

    await store.bucket.put('reactions/09998234567890-1a2b3c4d/u_a', '', {
      customMetadata: { k: 'melt' },
    });
    await store.bucket.put(
      'blocks/u_a/u_b',
      JSON.stringify({ blockerId: 'u_a', blockedId: 'u_b', blockedAt: NOW })
    );
    await store.bucket.put(
      'fediverse/followers/u_a/aHR0cHM',
      JSON.stringify({
        actorId: 'https://g0v.social/users/chihao',
        inbox: 'https://g0v.social/users/chihao/inbox',
        sharedInbox: 'https://g0v.social/inbox',
        handle: '@chihao@g0v.social',
        followedAt: NOW,
      })
    );
  }

  test('carries accounts across, defaulting the columns that did not exist', async () => {
    await putLegacyAccounts();
    const summary = await backfillLegacyAccounts(store);

    expect(summary.users).toBe(2);
    expect(summary.skipped).toEqual([]);

    const a = await getUser(store, 'u_a');
    expect(a?.tokenEpoch).toBe(3);
    expect(a?.violentMode).toBe(true);

    // A record from before 暴力模式 existed reads as an account that never
    // asked for uncooled content — which it never did.
    const b = await getUser(store, 'u_b');
    expect(b?.tokenEpoch).toBe(0);
    expect(b?.violentMode).toBe(false);
  });

  test('keeps the token epoch, so nobody is signed out by the cutover', async () => {
    // Defaulting this to 0 would make every live token's claim mismatch, which
    // reads to the app as 「登出所有裝置」 that nobody asked for.
    await putLegacyAccounts();
    await backfillLegacyAccounts(store);
    expect((await getUser(store, 'u_a'))?.tokenEpoch).toBe(3);
  });

  test('carries blocks and followers', async () => {
    await putLegacyAccounts();
    const summary = await backfillLegacyAccounts(store);

    expect(summary.blocks).toBe(1);
    expect(summary.followers).toBe(1);

    expect(await listBlockedIds(store, 'u_a')).toEqual(new Set(['u_b']));
    expect((await listFollowers(store, 'u_a')).map((f) => f.actorId)).toEqual([
      'https://g0v.social/users/chihao',
    ]);
  });

  test('reports a reaction whose post was never indexed rather than dying on it', async () => {
    // `reactions.post_id` references `posts`, and a bucket this old has
    // reactions on posts that were deleted back when nothing enforced that. One
    // of them throwing would mean the pass could never finish.
    await putLegacyAccounts();
    const summary = await backfillLegacyReactions(store);

    expect(summary.reactions).toBe(0);
    expect(summary.skipped).toEqual([
      { key: 'reactions/09998234567890-1a2b3c4d/u_a', reason: 'orphan' },
    ]);
  });

  test('carries a reaction once its post has been indexed', async () => {
    // Which is why reactions are their own pass, run after the post pass.
    await putLegacyAccounts();
    await putLegacy(archived('09998234567890-1a2b3c4d'));
    await backfillLegacyPostPage(store);

    const summary = await backfillLegacyReactions(store);
    expect(summary.reactions).toBe(1);
    expect(summary.skipped).toEqual([]);
  });

  test('is idempotent, so a retry is safe', async () => {
    // The whole pass is re-runnable from the start; a second run must not
    // duplicate a block or double-count anything.
    await putLegacyAccounts();
    await backfillLegacyAccounts(store);
    const second = await backfillLegacyAccounts(store);

    expect(second.skipped).toEqual([]);
    expect(await listBlockedIds(store, 'u_a')).toEqual(new Set(['u_b']));
    expect((await listFollowers(store, 'u_a'))).toHaveLength(1);
  });

  test('never touches R2', async () => {
    await putLegacyAccounts();
    const before = store.bucket.size();
    await backfillLegacyAccounts(store);
    expect(store.bucket.size()).toBe(before);
  });
});
