import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { deleteAccount } from '../src/account/delete';
import { putAppleLink, putPasskey } from '../src/storage/credentials';
import { addFollower } from '../src/storage/fediverse';
import { createPostId } from '../src/storage/posts';
import { putPost, type StoredPost } from '../src/storage/posts';
import { setReaction } from '../src/storage/reactions';
import { linkTopics } from '../src/storage/topics';
import { createUser } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';

const NOW = Date.parse('2026-08-03T06:00:00Z');

let bucket: ReturnType<typeof createFakeBucket>;

async function makePost(authorId: string, topics: string[] = []): Promise<StoredPost> {
  const post: StoredPost = {
    id: createPostId(NOW),
    authorId,
    text: '便當裡的茄子今天很軟爛',
    originalText: null,
    category: 'soft_daily',
    heat: analyzeHeat('便當裡的茄子今天很軟爛'),
    softenedBy: 'none',
    createdAt: NOW,
    topics,
    remote: null,
  };
  await putPost(bucket, post);
  await linkTopics(bucket, post.id, topics, {
    heat: post.heat.score,
    category: post.category,
    createdAt: NOW,
  });
  return post;
}

/** Every key currently in the bucket, for "is anything left" assertions. */
async function allKeys(): Promise<string[]> {
  const listed = await bucket.list({ prefix: '', limit: 1000 });
  return listed.objects.map((object) => object.key);
}

beforeEach(() => {
  bucket = createFakeBucket();
});

describe('deleteAccount', () => {
  test('removes the account record itself', async () => {
    await createUser(bucket, NOW, 'u_gone');

    const summary = await deleteAccount(bucket, 'u_gone');

    expect(summary.complete).toBe(true);
    expect(await allKeys()).toEqual([]);
  });

  test('removes their posts and the topic links those posts created', async () => {
    await createUser(bucket, NOW, 'u_gone');
    await makePost('u_gone', ['宵夜', '躺平']);
    await makePost('u_gone', ['宵夜']);

    const summary = await deleteAccount(bucket, 'u_gone');

    expect(summary.posts).toBe(2);
    expect(summary.topicLinks).toBe(3);
    expect((await allKeys()).filter((key) => key.startsWith('posts/'))).toEqual([]);
    expect((await allKeys()).filter((key) => key.startsWith('topics/'))).toEqual([]);
  });

  test('removes reactions on their posts *and* their reactions on other posts', async () => {
    await createUser(bucket, NOW, 'u_gone');
    const mine = await makePost('u_gone');
    const theirs = await makePost('u_other');

    // Somebody reacted to the departing user's post…
    await setReaction(bucket, mine.id, 'u_other', 'melt');
    // …and the departing user reacted to somebody else's.
    await setReaction(bucket, theirs.id, 'u_gone', 'sip');

    const summary = await deleteAccount(bucket, 'u_gone');

    expect(summary.reactions).toBe(2);
    expect((await allKeys()).filter((key) => key.startsWith('reactions/'))).toEqual([]);
  });

  test('removes every credential, so the account cannot be signed back into', async () => {
    await createUser(bucket, NOW, 'u_gone');
    await putPasskey(bucket, {
      credentialId: 'cred-a',
      userId: 'u_gone',
      publicKey: 'aaa',
      counter: 0,
      transports: ['internal'],
      label: 'iPhone',
      createdAt: NOW,
    });
    await putAppleLink(bucket, 'apple-subject', 'u_gone', NOW);

    const summary = await deleteAccount(bucket, 'u_gone');

    expect(summary.credentials).toBe(2);
    const left = await allKeys();
    expect(left.filter((key) => key.startsWith('auth/'))).toEqual([]);
  });

  test('removes the fediverse identity, so the actor stops resolving', async () => {
    await createUser(bucket, NOW, 'u_gone');
    await bucket.put('fediverse/keys/u_gone.json', JSON.stringify({ userId: 'u_gone' }));
    await addFollower(bucket, 'u_gone', {
      actorId: 'https://mastodon.social/users/someone',
      inbox: 'https://mastodon.social/users/someone/inbox',
      sharedInbox: null,
      handle: '@someone@mastodon.social',
      followedAt: NOW,
    });

    const summary = await deleteAccount(bucket, 'u_gone');

    expect(summary.followers).toBe(1);
    expect((await allKeys()).filter((key) => key.startsWith('fediverse/'))).toEqual([]);
  });

  test('leaves everybody else completely alone', async () => {
    await createUser(bucket, NOW, 'u_gone');
    await createUser(bucket, NOW, 'u_stays');
    await makePost('u_gone', ['宵夜']);
    const theirs = await makePost('u_stays', ['躺平']);
    await setReaction(bucket, theirs.id, 'u_stays', 'drift');
    await putPasskey(bucket, {
      credentialId: 'their-cred',
      userId: 'u_stays',
      publicKey: 'bbb',
      counter: 0,
      transports: [],
      label: null,
      createdAt: NOW,
    });

    await deleteAccount(bucket, 'u_gone');

    const left = await allKeys();
    expect(left).toContain('users/u_stays.json');
    expect(left.some((key) => key.startsWith(`posts/${theirs.id}`))).toBe(true);
    expect(left.some((key) => key.startsWith('topics/躺平/'))).toBe(true);
    expect(left).toContain('auth/passkeys/their-cred');
    expect(left.filter((key) => key.startsWith('reactions/'))).toHaveLength(1);
  });

  test('deleting an account that does not exist is not an error', async () => {
    const summary = await deleteAccount(bucket, 'u_never');
    expect(summary.complete).toBe(true);
    expect(summary.posts).toBe(0);
  });

  test('is idempotent — a second run finds nothing and still succeeds', async () => {
    await createUser(bucket, NOW, 'u_gone');
    await makePost('u_gone', ['宵夜']);

    await deleteAccount(bucket, 'u_gone');
    const second = await deleteAccount(bucket, 'u_gone');

    expect(second.complete).toBe(true);
    expect(second.posts).toBe(0);
    expect(await allKeys()).toEqual([]);
  });
});
