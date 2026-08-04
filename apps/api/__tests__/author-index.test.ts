// Authorship, the thing 「我的貼文」 is built on.
//
// The property that matters has not changed — a post cannot exist and be
// missing from its own author's list — but what guarantees it has. It used to
// be that `putPost` wrote an `authors/<userId>/<postId>` link so no caller
// could forget one; now the author is a column, so there is no second write to
// forget. These tests assert the behaviour rather than the mechanism, which is
// why most of them survived the move unchanged.

import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { deleteAccount } from '../src/account/delete';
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
import { createFakeStore } from './fake-d1';

const NOW = Date.parse('2026-08-03T06:00:00Z');

let store: ReturnType<typeof createFakeStore>;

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
  await putPost(store, post);
  return post;
}

beforeEach(() => {
  store = createFakeStore();
});

describe('author ids that are not xrend accounts', () => {
  /**
   * A federated post is authored by `remote:@someone@mastodon.social`, which
   * contains `@`, `:` and no `u_` prefix.
   *
   * This used to be delicate: authorship was the middle of a key, so reading it
   * back meant splitting `authors/<userId>/<postId>` on the *last* slash and
   * arguing about which segment was guaranteed not to contain one. As a column
   * the id is just a value, and the two kinds of author cannot be confused —
   * but they still have to stay separate, so the test stays.
   */
  test('a federated author keeps a list of its own', async () => {
    const remote = 'remote:@someone@mastodon.social';
    const theirs = await write(remote, NOW);
    const mine = await write('u_me', NOW - 1000);

    expect((await listAuthorPosts(store, remote, 20)).postIds).toEqual([theirs.id]);
    expect((await listAuthorPosts(store, 'u_me', 20)).postIds).toEqual([mine.id]);
  });
});

describe('listAuthorPosts', () => {
  test('returns the author their posts, newest first', async () => {
    const older = await write('u_me', NOW - 60_000);
    const newer = await write('u_me', NOW);

    const window = await listAuthorPosts(store, 'u_me', 20);

    expect(window.postIds).toEqual([newer.id, older.id]);
    expect(window.nextCursor).toBeNull();
  });

  test('returns nothing for an author who has written nothing', async () => {
    await write('u_someone_else', NOW);

    expect((await listAuthorPosts(store, 'u_me', 20)).postIds).toEqual([]);
  });

  test('never returns another account’s posts', async () => {
    const mine = await write('u_me', NOW);
    await write('u_them', NOW - 1000);
    await write('u_them', NOW - 2000);

    expect((await listAuthorPosts(store, 'u_me', 20)).postIds).toEqual([mine.id]);
  });

  // A post pulled from the feed by reports is still the author's, and this is
  // the only screen left where they can reach it to delete it.
  test('still lists a post that reports hid', async () => {
    const post = await write('u_me', NOW);
    await hidePost(store, post, NOW + 1000);

    expect((await listAuthorPosts(store, 'u_me', 20)).postIds).toEqual([post.id]);
  });

  test('drops a row whose body is gone rather than returning a hole', async () => {
    const post = await write('u_me', NOW);
    // Evict the cached body and delete the archived one: between them, the
    // state a delete that died after the row and before the object would leave.
    await store.db.prepare('UPDATE posts SET text = NULL WHERE id = ?').bind(post.id).run();
    await store.bucket.delete(`posts/${post.id}.json`);

    const window = await listAuthorPosts(store, 'u_me', 20);
    expect(window.postIds).toEqual([post.id]);
    // The route resolves ids through `getPosts`, which is where a row with
    // nothing behind it stops being visible. Rendering it would be a blank card.
    expect(await getPosts(store, window.postIds)).toEqual([]);
  });

  test('a row still inside the hot window needs no archive read at all', async () => {
    const post = await write('u_me', NOW);
    await store.bucket.delete(`posts/${post.id}.json`);

    // The body is cached on the row, so losing the archive changes nothing here.
    expect((await getPosts(store, [post.id])).map((p) => p.text)).toEqual([post.text]);
  });
});

describe('authorship is a column, not an index to keep in sync', () => {
  test('putPost alone makes a post appear in its author list', async () => {
    const post = await write('u_me', NOW);

    // There is no second write to forget. That used to be enforced by putting
    // the `authors/<userId>/<postId>` write inside `putPost`; now the guarantee
    // is structural, because the author *is* a column on the row.
    expect((await listAuthorPosts(store, 'u_me', 20)).postIds).toEqual([post.id]);
  });

  test('hidePost does not duplicate or drop the link', async () => {
    const post = await write('u_me', NOW);
    await hidePost(store, post, NOW + 1000);

    expect((await listAuthorPosts(store, 'u_me', 20)).postIds).toEqual([post.id]);
  });

  test('deletePost removes the row with the post', async () => {
    const post = await write('u_me', NOW);
    await deletePost(store, post);

    expect((await listAuthorPosts(store, 'u_me', 20)).postIds).toEqual([]);
    // The archived body goes too, so nothing is left to orphan.
    expect(await store.bucket.get(`posts/${post.id}.json`)).toBeNull();
  });

  test('deleting an account leaves nothing of its posts behind', async () => {
    await createUser(store, NOW, 'u_gone');
    const first = await write('u_gone', NOW);
    const second = await write('u_gone', NOW - 1000);

    const summary = await deleteAccount(store, 'u_gone');

    expect(summary.complete).toBe(true);
    expect(summary.posts).toBe(2);
    expect((await listAuthorPosts(store, 'u_gone', 20)).postIds).toEqual([]);
    for (const post of [first, second]) {
      expect(await store.bucket.get(`posts/${post.id}.json`)).toBeNull();
    }
  });
});
