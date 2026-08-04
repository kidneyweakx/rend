// 聯邦訂閱 storage.
//
// The properties that matter are the ones a subscription screen would quietly
// lie about if they broke: a source has exactly one category no matter who
// subscribes next, a source nobody subscribes to stops being polled, and the
// per-source post list cannot drift from the posts themselves.

import { analyzeHeat, sourceId } from '@repo/core';
import type { SourceRef } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { deleteAccount } from '../src/account/delete';
import { sourcePostKey } from '../src/storage/keys';
import { createPostId, deletePost, hidePost, putPost, type StoredPost } from '../src/storage/posts';
import {
  countSubscriptions,
  dueSources,
  forgetSubscriptions,
  getSource,
  isSubscribed,
  listSourcePosts,
  listSubscriptions,
  recordSourceRun,
  subscribe,
  unsubscribe,
} from '../src/storage/sources';
import { createUser } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';

const NOW = Date.parse('2026-08-04T06:00:00Z');
const CAT: SourceRef = { kind: 'tag', host: 'klog.tw', tag: '貓' };
const MATTY: SourceRef = { kind: 'actor', host: 'matters.town', user: 'hi176' };

let bucket: ReturnType<typeof createFakeBucket>;

beforeEach(() => {
  bucket = createFakeBucket();
});

function imported(source: SourceRef, createdAt: number): StoredPost {
  const text = '路邊的貓今天也很軟爛';
  return {
    id: createPostId(createdAt),
    authorId: 'remote:@someone@klog.tw',
    text,
    originalText: text,
    category: 'cat_calories',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt,
    topics: [],
    remote: {
      objectId: `https://klog.tw/objects/${createdAt}`,
      handle: '@someone@klog.tw',
      host: 'klog.tw',
      url: `https://klog.tw/@someone/${createdAt}`,
    },
    sourceId: sourceId(source),
  };
}

describe('subscribing', () => {
  test('registers the source and both index directions', async () => {
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);

    expect(await isSubscribed(bucket, 'u_a', sourceId(CAT))).toBe(true);
    expect(await countSubscriptions(bucket, 'u_a')).toBe(1);

    const mine = await listSubscriptions(bucket, 'u_a');
    expect(mine.map((source) => source.id)).toEqual([sourceId(CAT)]);
    expect(mine[0]?.category).toBe('cat_calories');
  });

  test('a second subscriber adopts the standing category rather than setting one', async () => {
    // The posts are shared, so two categories for one source would mean the
    // same post filed two ways depending on who was looking at it.
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    const second = await subscribe(bucket, 'u_b', CAT, 'food_treaty', NOW + 1000);

    expect(second.category).toBe('cat_calories');
    expect((await getSource(bucket, sourceId(CAT)))?.category).toBe('cat_calories');
  });

  test('keeps two accounts subscriptions apart', async () => {
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(bucket, 'u_b', MATTY, 'soft_daily', NOW);

    expect((await listSubscriptions(bucket, 'u_a')).map((s) => s.id)).toEqual([sourceId(CAT)]);
    expect((await listSubscriptions(bucket, 'u_b')).map((s) => s.id)).toEqual([sourceId(MATTY)]);
  });
});

describe('unsubscribing', () => {
  test('deregisters the source once the last subscriber leaves', async () => {
    // Otherwise the cron keeps requesting somebody else's server every fifteen
    // minutes for a subscription nobody holds.
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(bucket, 'u_b', CAT, 'cat_calories', NOW);

    await unsubscribe(bucket, 'u_a', sourceId(CAT));
    expect(await getSource(bucket, sourceId(CAT))).not.toBeNull();

    await unsubscribe(bucket, 'u_b', sourceId(CAT));
    expect(await getSource(bucket, sourceId(CAT))).toBeNull();
  });

  test('leaves the posts that already arrived', async () => {
    // They are in the feed and on topic pages already; removing them because
    // one person stopped following the source would be deleting other people's
    // reading material.
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    const post = imported(CAT, NOW);
    await putPost(bucket, post);

    await unsubscribe(bucket, 'u_a', sourceId(CAT));

    const window = await listSourcePosts(bucket, sourceId(CAT), 10);
    expect(window.postIds).toEqual([post.id]);
  });
});

describe('the per-source post index', () => {
  test('is written by putPost and removed by deletePost', async () => {
    const post = imported(CAT, NOW);
    await putPost(bucket, post);
    expect(await bucket.head(sourcePostKey(sourceId(CAT), post.id))).not.toBeNull();

    await deletePost(bucket, post);
    expect(await bucket.head(sourcePostKey(sourceId(CAT), post.id))).toBeNull();
  });

  test('survives hiding, so restoring puts a post back where it belongs', async () => {
    const post = imported(CAT, NOW);
    await putPost(bucket, post);
    await hidePost(bucket, post, NOW + 60_000);

    // Still indexed — the route filters hidden posts out when reading, rather
    // than the index forgetting them and a restore having nothing to restore.
    const window = await listSourcePosts(bucket, sourceId(CAT), 10);
    expect(window.postIds).toEqual([post.id]);
  });

  test('returns newest first', async () => {
    const older = imported(CAT, NOW - 60_000);
    const newer = imported(CAT, NOW);
    await putPost(bucket, older);
    await putPost(bucket, newer);

    const window = await listSourcePosts(bucket, sourceId(CAT), 10);
    expect(window.postIds).toEqual([newer.id, older.id]);
  });

  test('does not index a post that came from nowhere', async () => {
    const local: StoredPost = { ...imported(CAT, NOW), sourceId: null, remote: null };
    await putPost(bucket, local);

    const listed = await bucket.list({ prefix: 'srcposts/' });
    expect(listed.objects).toHaveLength(0);
  });
});

describe('scheduling', () => {
  test('orders by staleness, never-run first', async () => {
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(bucket, 'u_a', MATTY, 'soft_daily', NOW);
    await recordSourceRun(bucket, sourceId(CAT), { imported: 3, problem: null }, NOW);

    const due = await dueSources(bucket, 10);
    // MATTY has never run, so it is the one somebody is currently staring at.
    expect(due.map((source) => source.id)).toEqual([sourceId(MATTY), sourceId(CAT)]);
  });

  test('records what the last round actually got', async () => {
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    await recordSourceRun(bucket, sourceId(CAT), { imported: 0, problem: 'auth_required' }, NOW);

    const stored = await getSource(bucket, sourceId(CAT));
    expect(stored?.lastImported).toBe(0);
    expect(stored?.lastProblem).toBe('auth_required');
    expect(stored?.lastRunAt).toBe(NOW);
  });

  test('honours the per-round budget', async () => {
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(bucket, 'u_a', MATTY, 'soft_daily', NOW);
    expect(await dueSources(bucket, 1)).toHaveLength(1);
  });
});

describe('account deletion', () => {
  test('drops subscriptions and deregisters what nobody else holds', async () => {
    await createUser(bucket, NOW, 'u_a');
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(bucket, 'u_b', MATTY, 'soft_daily', NOW);
    await subscribe(bucket, 'u_a', MATTY, 'soft_daily', NOW);

    const summary = await deleteAccount(bucket, 'u_a');

    expect(summary.subscriptions).toBe(2);
    expect(await countSubscriptions(bucket, 'u_a')).toBe(0);
    // Only u_a held this one, so nothing should still be polling it.
    expect(await getSource(bucket, sourceId(CAT))).toBeNull();
    // u_b is still reading Matty, so that registration stays.
    expect(await getSource(bucket, sourceId(MATTY))).not.toBeNull();
  });

  test('forgetSubscriptions reports what it managed to reach', async () => {
    await subscribe(bucket, 'u_a', CAT, 'cat_calories', NOW);
    expect(await forgetSubscriptions(bucket, 'u_a')).toEqual({ count: 1, truncated: false });
  });
});
