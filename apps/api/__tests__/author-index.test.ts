// The `authors/<userId>/<postId>` index behind 「我的貼文」.
//
// The property that matters is that it cannot drift from `posts/`: the link is
// written by `putPost` and removed by `deletePost`, so no route can create a
// post that is missing from its own author's list.

import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { deleteAccount } from '../src/account/delete';
import { authorLinkKey, parseAuthorLinkKey } from '../src/storage/keys';
import {
  createPostId,
  deletePost,
  getPosts,
  hidePost,
  listAuthorPosts,
  putPost,
  type StoredPost,
} from '../src/storage/posts';
import { createUser } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';

const NOW = Date.parse('2026-08-03T06:00:00Z');

let bucket: ReturnType<typeof createFakeBucket>;

function draft(authorId: string, createdAt: number): StoredPost {
  const text = '便當裡的茄子今天很軟爛';
  return {
    id: createPostId(createdAt),
    authorId,
    text,
    originalText: null,
    category: 'soft_daily',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt,
    topics: [],
    remote: null,
  };
}

async function write(authorId: string, createdAt: number): Promise<StoredPost> {
  const post = draft(authorId, createdAt);
  await putPost(bucket, post);
  return post;
}

beforeEach(() => {
  bucket = createFakeBucket();
});

describe('author link keys', () => {
  test('round-trips a xrend user id', () => {
    const postId = createPostId(NOW);
    expect(parseAuthorLinkKey(authorLinkKey('u_abc', postId))).toEqual({
      userId: 'u_abc',
      postId,
    });
  });

  // Federated posts are stored under `remote:@someone@mastodon.social`, so the
  // author segment contains characters a xrend id never does.
  test('round-trips a federated author id', () => {
    const userId = 'remote:@someone@mastodon.social';
    const postId = createPostId(NOW);
    expect(parseAuthorLinkKey(authorLinkKey(userId, postId))).toEqual({ userId, postId });
  });

  test('rejects a key whose last segment is not a post id', () => {
    expect(parseAuthorLinkKey('authors/u_abc/not-a-post')).toBeNull();
    expect(parseAuthorLinkKey('authors/u_abc/')).toBeNull();
    expect(parseAuthorLinkKey('posts/09998234567890-1a2b3c4d.json')).toBeNull();
  });
});

describe('listAuthorPosts', () => {
  test('returns the author their posts, newest first', async () => {
    const older = await write('u_me', NOW - 60_000);
    const newer = await write('u_me', NOW);

    const window = await listAuthorPosts(bucket, 'u_me', 20);

    expect(window.postIds).toEqual([newer.id, older.id]);
    expect(window.nextCursor).toBeNull();
  });

  test('returns nothing for an author who has written nothing', async () => {
    await write('u_someone_else', NOW);

    expect((await listAuthorPosts(bucket, 'u_me', 20)).postIds).toEqual([]);
  });

  test('never returns another account’s posts', async () => {
    const mine = await write('u_me', NOW);
    await write('u_them', NOW - 1000);
    await write('u_them', NOW - 2000);

    expect((await listAuthorPosts(bucket, 'u_me', 20)).postIds).toEqual([mine.id]);
  });

  // A post pulled from the feed by reports is still the author's, and this is
  // the only screen left where they can reach it to delete it.
  test('still lists a post that reports hid', async () => {
    const post = await write('u_me', NOW);
    await hidePost(bucket, post, NOW + 1000);

    expect((await listAuthorPosts(bucket, 'u_me', 20)).postIds).toEqual([post.id]);
  });

  test('drops a link whose post is gone rather than returning a hole', async () => {
    const post = await write('u_me', NOW);
    // Delete the body only — the state a delete that died between its two calls
    // would leave behind.
    await bucket.delete(`posts/${post.id}.json`);

    const window = await listAuthorPosts(bucket, 'u_me', 20);
    expect(window.postIds).toEqual([post.id]);
    // The route resolves ids through `getPosts`, which is where the dangling
    // link stops being visible.
    expect(await getPosts(bucket, window.postIds)).toEqual([]);
  });
});

describe('the index tracks posts/', () => {
  test('putPost writes the link, so no caller can forget to', async () => {
    const post = await write('u_me', NOW);

    expect(await bucket.get(authorLinkKey('u_me', post.id))).not.toBeNull();
  });

  test('hidePost does not duplicate or drop the link', async () => {
    const post = await write('u_me', NOW);
    await hidePost(bucket, post, NOW + 1000);

    expect((await listAuthorPosts(bucket, 'u_me', 20)).postIds).toEqual([post.id]);
  });

  test('deletePost removes the link with the post', async () => {
    const post = await write('u_me', NOW);
    await deletePost(bucket, post);

    expect((await listAuthorPosts(bucket, 'u_me', 20)).postIds).toEqual([]);
    expect(await bucket.get(authorLinkKey('u_me', post.id))).toBeNull();
  });

  test('deleting an account leaves no author links behind', async () => {
    await createUser(bucket, NOW, 'u_gone');
    await write('u_gone', NOW);
    await write('u_gone', NOW - 1000);

    const summary = await deleteAccount(bucket, 'u_gone');

    expect(summary.complete).toBe(true);
    const listed = await bucket.list({ prefix: 'authors/', limit: 1000 });
    expect(listed.objects).toEqual([]);
  });
});
