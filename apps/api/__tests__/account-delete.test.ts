import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { deleteAccount } from '../src/account/delete';
import { putAppleLink, putPasskey } from '../src/storage/credentials';
import { addFollower } from '../src/storage/fediverse';
import { countReporters, putReport } from '../src/storage/moderation';
import { createPostId } from '../src/storage/posts';
import { putPost, type StoredPost } from '../src/storage/posts';
import { registerPushDevice } from '../src/storage/push';
import { readReactions, setReaction } from '../src/storage/reactions';
import { listTopicPosts } from '../src/storage/topics';
import { createUser, getUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const NOW = Date.parse('2026-08-03T06:00:00Z');

let store: ReturnType<typeof createFakeStore>;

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
  await putPost(store, post);
  return post;
}

/** Every key currently in the store.bucket, for "is anything left" assertions. */
async function allKeys(): Promise<string[]> {
  const listed = await store.bucket.list({ prefix: '', limit: 1000 });
  return listed.objects.map((object) => object.key);
}

beforeEach(() => {
  store = createFakeStore();
});

describe('deleteAccount', () => {
  test('removes the account record itself', async () => {
    await createUser(store, NOW, 'u_gone');

    const summary = await deleteAccount(store, 'u_gone');

    expect(summary.complete).toBe(true);
    expect(await allKeys()).toEqual([]);
  });

  test('removes their posts and the topic links those posts created', async () => {
    await createUser(store, NOW, 'u_gone');
    await makePost('u_gone', ['宵夜', '躺平']);
    await makePost('u_gone', ['宵夜']);

    const summary = await deleteAccount(store, 'u_gone');

    expect(summary.posts).toBe(2);
    expect(summary.topicLinks).toBe(3);
    expect((await allKeys()).filter((key) => key.startsWith('posts/'))).toEqual([]);
    expect((await listTopicPosts(store, '宵夜', 20)).postIds).toEqual([]);
    expect((await listTopicPosts(store, '躺平', 20)).postIds).toEqual([]);
  });

  test('removes reactions on their posts *and* their reactions on other posts', async () => {
    await createUser(store, NOW, 'u_gone');
    const mine = await makePost('u_gone');
    const theirs = await makePost('u_other');

    // Somebody reacted to the departing user's post…
    await setReaction(store, mine.id, 'u_other', 'melt');
    // …and the departing user reacted to somebody else's.
    await setReaction(store, theirs.id, 'u_gone', 'sip');

    const summary = await deleteAccount(store, 'u_gone');

    expect(summary.reactions).toBe(2);
    expect((await allKeys()).filter((key) => key.startsWith('reactions/'))).toEqual([]);
  });

  test('removes reports by them and on their posts without touching unrelated reports', async () => {
    await createUser(store, NOW, 'u_gone');
    const mine = await makePost('u_gone');
    const theirs = await makePost('u_other');

    await putReport(store, {
      postId: mine.id,
      reporterId: 'u_other',
      reason: 'spam',
      note: null,
      createdAt: NOW,
    });
    await putReport(store, {
      postId: theirs.id,
      reporterId: 'u_gone',
      reason: 'harassment',
      note: null,
      createdAt: NOW + 1,
    });
    await putReport(store, {
      postId: theirs.id,
      reporterId: 'u_stays',
      reason: 'hate',
      note: null,
      createdAt: NOW + 2,
    });

    const summary = await deleteAccount(store, 'u_gone');

    expect(summary.reports).toBe(2);
    expect(await countReporters(store, mine.id)).toBe(0);
    expect(await countReporters(store, theirs.id)).toBe(1);
  });

  test('removes every credential, so the account cannot be signed back into', async () => {
    await createUser(store, NOW, 'u_gone');
    await putPasskey(store.bucket, {
      credentialId: 'cred-a',
      userId: 'u_gone',
      publicKey: 'aaa',
      counter: 0,
      transports: ['internal'],
      label: 'iPhone',
      createdAt: NOW,
    });
    await putAppleLink(store.bucket, 'apple-subject', 'u_gone', NOW);

    const summary = await deleteAccount(store, 'u_gone');

    expect(summary.credentials).toBe(2);
    const left = await allKeys();
    expect(left.filter((key) => key.startsWith('auth/'))).toEqual([]);
  });

  test('removes the fediverse identity, so the actor stops resolving', async () => {
    await createUser(store, NOW, 'u_gone');
    await store.bucket.put('fediverse/keys/u_gone.json', JSON.stringify({ userId: 'u_gone' }));
    await addFollower(store, 'u_gone', {
      actorId: 'https://mastodon.social/users/someone',
      inbox: 'https://mastodon.social/users/someone/inbox',
      sharedInbox: null,
      handle: '@someone@mastodon.social',
      followedAt: NOW,
    });

    const summary = await deleteAccount(store, 'u_gone');

    expect(summary.followers).toBe(1);
    expect((await allKeys()).filter((key) => key.startsWith('fediverse/'))).toEqual([]);
  });

  test('removes their push device tokens, so no wake is ever sent for them again', async () => {
    await createUser(store, NOW, 'u_gone');
    await createUser(store, NOW, 'u_stays');
    for (const [token, userId] of [
      ['ExponentPushToken[gone-phone]', 'u_gone'],
      ['ExponentPushToken[gone-ipad]', 'u_gone'],
      ['ExponentPushToken[their-phone]', 'u_stays'],
    ] as const) {
      await registerPushDevice(store, { token, userId, wakeEnabled: true, generation: 'g', now: NOW });
    }

    await deleteAccount(store, 'u_gone');

    const { results } = await store.db
      .prepare('SELECT token, user_id FROM push_devices')
      .all<{ token: string; user_id: string }>();
    expect(results).toEqual([{ token: 'ExponentPushToken[their-phone]', user_id: 'u_stays' }]);
  });

  test('leaves everybody else completely alone', async () => {
    await createUser(store, NOW, 'u_gone');
    await createUser(store, NOW, 'u_stays');
    await makePost('u_gone', ['宵夜']);
    const theirs = await makePost('u_stays', ['躺平']);
    await setReaction(store, theirs.id, 'u_stays', 'drift');
    await putPasskey(store.bucket, {
      credentialId: 'their-cred',
      userId: 'u_stays',
      publicKey: 'bbb',
      counter: 0,
      transports: [],
      label: null,
      createdAt: NOW,
    });

    await deleteAccount(store, 'u_gone');

    const left = await allKeys();
    expect(await getUser(store, 'u_stays')).not.toBeNull();
    expect(left.some((key) => key.startsWith(`posts/${theirs.id}`))).toBe(true);
    expect((await listTopicPosts(store, '躺平', 20)).postIds).toEqual([theirs.id]);
    expect(left).toContain('auth/passkeys/their-cred');
    // Somebody else's reaction on somebody else's post is none of this run's
    // business, in either direction.
    expect((await readReactions(store, theirs.id, 'u_stays')).viewer).toBe('drift');
  });

  test('deleting an account that does not exist is not an error', async () => {
    const summary = await deleteAccount(store, 'u_never');
    expect(summary.complete).toBe(true);
    expect(summary.posts).toBe(0);
  });

  test('is idempotent — a second run finds nothing and still succeeds', async () => {
    await createUser(store, NOW, 'u_gone');
    await makePost('u_gone', ['宵夜']);

    await deleteAccount(store, 'u_gone');
    const second = await deleteAccount(store, 'u_gone');

    expect(second.complete).toBe(true);
    expect(second.posts).toBe(0);
    expect(await allKeys()).toEqual([]);
  });
});
