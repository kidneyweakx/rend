// 聯邦訂閱 storage.
//
// The properties that matter are the ones a subscription screen would quietly
// lie about if they broke: a source has exactly one category no matter who
// subscribes next, a source nobody subscribes to stops being polled, and the
// per-source post list cannot drift from the posts themselves.

import { analyzeHeat, sourceId } from '@repo/core';
import type { SourceProblem, SourceRef } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { deleteAccount } from '../src/account/delete';
import {
  associatePostSource,
  createPostId,
  deletePost,
  getPost,
  hidePost,
  putPost,
  type StoredPost,
} from '../src/storage/posts';
import {
  backoffFor,
  countPostsBySource,
  countSourceBacklog,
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
import { createFakeStore } from './fake-d1';

const NOW = Date.parse('2026-08-04T06:00:00Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const CAT: SourceRef = { kind: 'tag', host: 'klog.tw', tag: '貓' };
const MATTY: SourceRef = { kind: 'actor', host: 'matters.town', user: 'hi176' };

let store: ReturnType<typeof createFakeStore>;

beforeEach(async () => {
  store = createFakeStore();
  await createUser(store, NOW, 'u_a');
  await createUser(store, NOW, 'u_b');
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
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);

    expect(await isSubscribed(store, 'u_a', sourceId(CAT))).toBe(true);
    expect(await countSubscriptions(store, 'u_a')).toBe(1);

    const mine = await listSubscriptions(store, 'u_a');
    expect(mine.map((source) => source.id)).toEqual([sourceId(CAT)]);
    expect(mine[0]?.category).toBe('cat_calories');
  });

  test('a second subscriber adopts the standing category rather than setting one', async () => {
    // The posts are shared, so two categories for one source would mean the
    // same post filed two ways depending on who was looking at it.
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    const second = await subscribe(store, 'u_b', CAT, 'food_treaty', NOW + 1000);

    expect(second.category).toBe('cat_calories');
    expect((await getSource(store, sourceId(CAT)))?.category).toBe('cat_calories');
  });

  test('keeps two accounts subscriptions apart', async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(store, 'u_b', MATTY, 'soft_daily', NOW);

    expect((await listSubscriptions(store, 'u_a')).map((s) => s.id)).toEqual([sourceId(CAT)]);
    expect((await listSubscriptions(store, 'u_b')).map((s) => s.id)).toEqual([sourceId(MATTY)]);
  });
});

describe('unsubscribing', () => {
  test('deregisters the source once the last subscriber leaves', async () => {
    // Otherwise the cron keeps requesting somebody else's server every fifteen
    // minutes for a subscription nobody holds.
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(store, 'u_b', CAT, 'cat_calories', NOW);

    await unsubscribe(store, 'u_a', sourceId(CAT));
    expect(await getSource(store, sourceId(CAT))).not.toBeNull();

    await unsubscribe(store, 'u_b', sourceId(CAT));
    expect(await getSource(store, sourceId(CAT))).toBeNull();
  });

  test('leaves the posts that already arrived', async () => {
    // They are in the feed and on topic pages already; removing them because
    // one person stopped following the source would be deleting other people's
    // reading material.
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    const post = imported(CAT, NOW);
    await putPost(store, post);

    await unsubscribe(store, 'u_a', sourceId(CAT));

    const window = await listSourcePosts(store, sourceId(CAT), 10);
    expect(window.postIds).toEqual([post.id]);
  });
});

describe('the per-source post index', () => {
  test('follows the post in and out, with nothing to keep in sync', async () => {
    const post = imported(CAT, NOW);
    await putPost(store, post);
    expect((await listSourcePosts(store, sourceId(CAT), 10)).postIds).toEqual([post.id]);

    await deletePost(store, post);
    expect((await listSourcePosts(store, sourceId(CAT), 10)).postIds).toEqual([]);
  });

  test('survives hiding, so restoring puts a post back where it belongs', async () => {
    const post = imported(CAT, NOW);
    await putPost(store, post);
    await hidePost(store, post, NOW + 60_000);

    // Still indexed — the route filters hidden posts out when reading, rather
    // than the index forgetting them and a restore having nothing to restore.
    const window = await listSourcePosts(store, sourceId(CAT), 10);
    expect(window.postIds).toEqual([post.id]);
  });

  test('returns newest first', async () => {
    const older = imported(CAT, NOW - 60_000);
    const newer = imported(CAT, NOW);
    await putPost(store, older);
    await putPost(store, newer);

    const window = await listSourcePosts(store, sourceId(CAT), 10);
    expect(window.postIds).toEqual([newer.id, older.id]);
  });

  test('does not index a post that came from nowhere', async () => {
    const local: StoredPost = {
      ...imported(CAT, NOW),
      sourceId: null,
      remote: null,
    };
    await putPost(store, local);

    // A locally composed post has no source, so it belongs to no source's list.
    expect((await listSourcePosts(store, sourceId(CAT), 10)).postIds).toEqual([]);
  });

  test('one post keeps every source that acquired it while retaining its first provenance', async () => {
    const first = imported(CAT, NOW);
    await putPost(store, first);
    await putPost(store, { ...first, sourceId: sourceId(MATTY) });

    expect((await listSourcePosts(store, sourceId(CAT), 10)).postIds).toEqual([first.id]);
    expect((await listSourcePosts(store, sourceId(MATTY), 10)).postIds).toEqual([first.id]);
    expect(await countPostsBySource(store, [sourceId(CAT), sourceId(MATTY)])).toEqual(
      new Map([
        [sourceId(CAT), 1],
        [sourceId(MATTY), 1],
      ])
    );
    expect((await getPost(store, first.id))?.sourceId).toBe(sourceId(CAT));
  });

  test('associating a stale dedupe marker for a deleted post is a harmless no-op', async () => {
    const deleted = imported(CAT, NOW);
    await putPost(store, deleted);
    await deletePost(store, deleted);

    await expect(associatePostSource(store, deleted.id, sourceId(MATTY))).resolves.toBeUndefined();
    expect((await listSourcePosts(store, sourceId(MATTY), 10)).postIds).toEqual([]);
  });
});

describe('scheduling', () => {
  test('orders by staleness, never-run first', async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(store, 'u_a', MATTY, 'soft_daily', NOW);
    await recordSourceRun(store, sourceId(CAT), { imported: 3, problem: null }, NOW);

    const due = await dueSources(store, 10);
    // MATTY has never run, so it is the one somebody is currently staring at.
    expect(due.map((source) => source.id)).toEqual([sourceId(MATTY), sourceId(CAT)]);
  });

  test('records what the last round actually got', async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    await recordSourceRun(store, sourceId(CAT), { imported: 0, problem: 'auth_required' }, NOW);

    const stored = await getSource(store, sourceId(CAT));
    expect(stored?.lastImported).toBe(0);
    expect(stored?.lastProblem).toBe('auth_required');
    expect(stored?.lastRunAt).toBe(NOW);
  });

  test('honours the per-round budget', async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(store, 'u_a', MATTY, 'soft_daily', NOW);
    expect(await dueSources(store, 1, { now: NOW })).toHaveLength(1);
  });

  test('takes at most one source per host per round, and the skipped one goes first next time', async () => {
    const other: SourceRef = { kind: 'actor', host: 'matters.town', user: 'someone' };
    await subscribe(store, 'u_a', MATTY, 'soft_daily', NOW);
    await subscribe(store, 'u_a', other, 'soft_daily', NOW);
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);

    const first = await dueSources(store, 10, { now: NOW });
    expect(first.map((source) => source.ref.host).sort()).toEqual(['klog.tw', 'matters.town']);

    for (const source of first) {
      await recordSourceRun(store, source.id, { imported: 0, problem: null }, NOW);
    }
    const second = await dueSources(store, 10, { now: NOW + 1 });
    expect(second[0]?.ref.host).toBe('matters.town');
    expect(second[0]?.id).not.toBe(first.find((s) => s.ref.host === 'matters.town')?.id);
  });

  test('a busy host passed in by the caller is skipped too', async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    expect(await dueSources(store, 10, { now: NOW, busyHosts: ['KLOG.tw'] })).toEqual([]);
  });
});

describe('backoff', () => {
  const run = (problem: SourceProblem | null, at: number, failed = problem !== null) =>
    recordSourceRun(store, sourceId(CAT), { imported: 0, problem, failed }, at);

  beforeEach(async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
  });

  test('a transient failure rests for doubling intervals, capped at six hours', () => {
    expect(backoffFor('unreachable', 1)).toBe(15 * MINUTE);
    expect(backoffFor('unreachable', 2)).toBe(30 * MINUTE);
    expect(backoffFor('unreachable', 3)).toBe(60 * MINUTE);
    expect(backoffFor('unreachable', 50)).toBe(6 * HOUR);
  });

  test('a refusal rests for a day, however many times it happened', () => {
    for (const problem of ['auth_required', 'not_found', 'unsupported'] as const) {
      expect(backoffFor(problem, 1)).toBe(24 * HOUR);
    }
  });

  test('a failing source is not due until its backoff expires', async () => {
    await run('unreachable', NOW);
    expect(await dueSources(store, 10, { now: NOW + 14 * MINUTE })).toEqual([]);
    expect(await dueSources(store, 10, { now: NOW + 15 * MINUTE })).toHaveLength(1);

    await run('unreachable', NOW + 15 * MINUTE);
    expect(await dueSources(store, 10, { now: NOW + 44 * MINUTE })).toEqual([]);
    expect(await dueSources(store, 10, { now: NOW + 45 * MINUTE })).toHaveLength(1);
    expect(await countSourceBacklog(store, NOW + 44 * MINUTE)).toEqual({
      registered: 1,
      backingOff: 1,
    });
  });

  test('a success — even one that found nothing — resets it', async () => {
    await run('auth_required', NOW);
    await run('empty', NOW + 25 * HOUR, false);

    expect((await getSource(store, sourceId(CAT)))?.lastProblem).toBe('empty');
    expect(await dueSources(store, 10, { now: NOW + 25 * HOUR })).toHaveLength(1);
    await run('unreachable', NOW + 26 * HOUR);
    // Counting from one again, not from where the old streak left off.
    expect(await dueSources(store, 10, { now: NOW + 26 * HOUR + 15 * MINUTE })).toHaveLength(1);
  });
});

describe('account deletion', () => {
  test('drops subscriptions and deregisters what nobody else holds', async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    await subscribe(store, 'u_b', MATTY, 'soft_daily', NOW);
    await subscribe(store, 'u_a', MATTY, 'soft_daily', NOW);

    const summary = await deleteAccount(store, 'u_a');

    expect(summary.subscriptions).toBe(2);
    expect(await countSubscriptions(store, 'u_a')).toBe(0);
    // Only u_a held this one, so nothing should still be polling it.
    expect(await getSource(store, sourceId(CAT))).toBeNull();
    // u_b is still reading Matty, so that registration stays.
    expect(await getSource(store, sourceId(MATTY))).not.toBeNull();
  });

  test('forgetSubscriptions returns the complete deleted count', async () => {
    await subscribe(store, 'u_a', CAT, 'cat_calories', NOW);
    expect(await forgetSubscriptions(store, 'u_a')).toBe(1);
  });
});
