// Metadata that requests filter, sort, count, or group belongs in D1.
//
// These tests stay at the storage API seam: callers should not know which SQL
// statements implement a topic directory or a report count. The observable
// contract is that `putPost` publishes its topic links atomically, the reads are
// complete, and none of those metadata operations touches the R2 body archive.

import { analyzeHeat, sourceId, type SourceRef } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import {
  countReporters,
  deleteReportsFor,
  listReportsFor,
  putReport,
} from '../src/storage/moderation';
import {
  addFollower,
  countFollowers,
  listFollowers,
  removeFollower,
} from '../src/storage/fediverse';
import { createPostId, putPost, type StoredPost } from '../src/storage/posts';
import {
  countSubscriptions,
  dueSources,
  getSource,
  listSubscriptions,
  subscribe,
  unsubscribe,
} from '../src/storage/sources';
import type { Store } from '../src/storage/store';
import { listTopicPosts, readTopicDirectory } from '../src/storage/topics';
import { createUser } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';
import { createFakeD1 } from './fake-d1';

const NOW = Date.parse('2026-08-04T06:00:00Z');
const CAT: SourceRef = { kind: 'tag', host: 'klog.tw', tag: '貓' };

function countingStore(): Store & { archiveReads: () => number } {
  const bucket = createFakeBucket();
  let reads = 0;
  const counted = new Proxy(bucket, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (property === 'get' || property === 'head' || property === 'list') reads += 1;
        return (value as (...values: unknown[]) => unknown).apply(target, args);
      };
    },
  });

  return { db: createFakeD1(), bucket: counted, archiveReads: () => reads };
}

function draft(overrides: Partial<StoredPost> = {}): StoredPost {
  const text = '便當裡的茄子今天很軟爛';
  return {
    id: createPostId(NOW),
    authorId: 'u_author',
    text,
    originalText: null,
    category: 'soft_daily',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt: NOW,
    topics: ['日常', '宵夜'],
    remote: null,
    ...overrides,
  };
}

let store: ReturnType<typeof countingStore>;

beforeEach(() => {
  store = countingStore();
});

describe('topic index', () => {
  test('publishes a post and its topic links as one storage operation', async () => {
    const post = draft();
    await putPost(store, post);
    const before = store.archiveReads();

    const page = await listTopicPosts(store, '日常', 20);
    const directory = await readTopicDirectory(store);

    expect(page.postIds).toEqual([post.id]);
    expect(page.metas.get(post.id)).toMatchObject({
      category: post.category,
      createdAt: post.createdAt,
      heat: post.heat.score,
    });
    expect(directory).toEqual({
      summaries: [
        {
          name: '宵夜',
          postCount: 1,
          sampled: false,
          softness: 1,
          lastPostAt: NOW,
        },
        {
          name: '日常',
          postCount: 1,
          sampled: false,
          softness: 1,
          lastPostAt: NOW,
        },
      ],
      sampled: false,
    });
    expect(store.archiveReads()).toBe(before);
  });

  test('defaults to hiding raw and moderated posts from topic reads', async () => {
    const visible = draft();
    const raw = draft({ id: createPostId(NOW - 1), raw: true });
    const hidden = draft({ id: createPostId(NOW - 2), hiddenAt: NOW });
    await putPost(store, visible);
    await putPost(store, raw);
    await putPost(store, hidden);

    expect((await listTopicPosts(store, '日常', 20)).postIds).toEqual([visible.id]);
    expect(
      (await listTopicPosts(store, '日常', 20, undefined, { includeRaw: true })).postIds
    ).toEqual([visible.id, raw.id]);
  });
});

describe('report index', () => {
  test('keeps one report per person and exposes no reporter identity to review', async () => {
    const post = draft();
    await putPost(store, post);
    const before = store.archiveReads();

    const report = {
      postId: post.id,
      reporterId: 'u_reporter',
      reason: 'harassment' as const,
      note: '針對某個人',
      createdAt: NOW,
    };
    await putReport(store, report);
    await putReport(store, report);

    expect(await countReporters(store, post.id)).toBe(1);
    expect(await listReportsFor(store, post.id)).toEqual([
      { reason: 'harassment', note: '針對某個人', createdAt: NOW },
    ]);
    expect(store.archiveReads()).toBe(before);

    await deleteReportsFor(store, post.id);
    expect(await countReporters(store, post.id)).toBe(0);
  });
});

describe('federated source index', () => {
  test('registers, lists, schedules and removes a source without reading R2', async () => {
    await createUser(store, NOW, 'u_reader');
    const before = store.archiveReads();

    await subscribe(store, 'u_reader', CAT, 'cat_calories', NOW);

    expect(await countSubscriptions(store, 'u_reader')).toBe(1);
    expect((await listSubscriptions(store, 'u_reader')).map((source) => source.id)).toEqual([
      sourceId(CAT),
    ]);
    expect((await dueSources(store, 10)).map((source) => source.id)).toEqual([sourceId(CAT)]);
    expect(store.archiveReads()).toBe(before);

    await unsubscribe(store, 'u_reader', sourceId(CAT));
    expect(await getSource(store, sourceId(CAT))).toBeNull();
  });
});

describe('follower index', () => {
  test('deduplicates, counts and removes followers without reading R2', async () => {
    await createUser(store, NOW, 'u_author');
    const before = store.archiveReads();
    const follower = {
      actorId: 'https://mastodon.social/users/someone',
      inbox: 'https://mastodon.social/users/someone/inbox',
      sharedInbox: 'https://mastodon.social/inbox',
      handle: '@someone@mastodon.social',
      followedAt: NOW,
    };

    await addFollower(store, 'u_author', follower);
    await addFollower(store, 'u_author', follower);

    expect(await countFollowers(store, 'u_author')).toBe(1);
    expect(await listFollowers(store, 'u_author')).toEqual([follower]);
    expect(store.archiveReads()).toBe(before);

    await removeFollower(store, 'u_author', follower.actorId);
    expect(await countFollowers(store, 'u_author')).toBe(0);
  });
});
