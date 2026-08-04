// The review queue. What matters is the gate (nobody reaches these without the
// secret, and they do not exist without one configured) and that restoring
// actually sticks.

import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { operatorRoutes } from '../src/routes/operator';
import { authorLinkKey } from '../src/storage/keys';
import { putReport } from '../src/storage/moderation';
import { getPost, hidePost, putPost, type StoredPost } from '../src/storage/posts';
import { setReaction } from '../src/storage/reactions';
import { createPostId } from '../src/storage/posts';
import { linkTopics } from '../src/storage/topics';
import { createFakeBucket } from './fake-bucket';

const SECRET = 'operator-secret-do-not-ship';
const NOW = Date.parse('2026-08-03T06:00:00Z');

let bucket: ReturnType<typeof createFakeBucket>;

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/v1/operator', operatorRoutes);
  return instance;
}

// Overrides rather than a defaulted parameter: `env(undefined)` would fall back
// to the default and quietly hand the secret to a test asserting its absence.
const env = (overrides: Partial<Env> = {}): Env =>
  ({
    XREND_BUCKET: bucket,
    SESSION_SECRET: 'unused',
    OPERATOR_TOKEN: SECRET,
    ...overrides,
  }) as Env;

function call(path: string, init: RequestInit = {}, token: string | undefined = SECRET) {
  return app().request(
    path,
    { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } },
    env()
  );
}

async function makePost(id: string, topics: string[] = []): Promise<StoredPost> {
  const text = '便當裡的茄子今天很軟爛';
  const post: StoredPost = {
    id: createPostId(NOW - id.length),
    authorId: 'u_author',
    text,
    originalText: null,
    category: 'soft_daily',
    heat: analyzeHeat(text),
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

async function hidden(topics: string[] = []): Promise<StoredPost> {
  const post = await makePost('h', topics);
  return hidePost(bucket, post, NOW + 1000);
}

beforeEach(() => {
  bucket = createFakeBucket();
});

describe('the operator gate', () => {
  test('every route 404s when OPERATOR_TOKEN is unset', async () => {
    const response = await app().request(
      '/v1/operator/hidden',
      { headers: { authorization: `Bearer ${SECRET}` } },
      env({ OPERATOR_TOKEN: undefined })
    );
    // Not 401: an instance with no operator configured should not advertise
    // that these routes exist and are merely locked.
    expect(response.status).toBe(404);
  });

  test('rejects a wrong secret', async () => {
    expect((await call('/v1/operator/hidden', {}, 'not-the-secret')).status).toBe(401);
  });

  test('rejects a secret that is a prefix of the real one', async () => {
    expect((await call('/v1/operator/hidden', {}, SECRET.slice(0, -1))).status).toBe(401);
  });

  test('rejects a missing or malformed authorization header', async () => {
    expect((await app().request('/v1/operator/hidden', {}, env())).status).toBe(401);
    expect(
      (await app().request('/v1/operator/hidden', { headers: { authorization: SECRET } }, env()))
        .status
    ).toBe(401);
  });

  test('accepts the configured secret', async () => {
    expect((await call('/v1/operator/hidden')).status).toBe(200);
  });
});

describe('the hidden queue', () => {
  test('lists a hidden post with the reasons given', async () => {
    const post = await hidden();
    await putReport(bucket, {
      postId: post.id,
      reporterId: 'u_one',
      reason: 'harassment',
      note: '針對某個人',
      createdAt: NOW + 1,
    });
    await putReport(bucket, {
      postId: post.id,
      reporterId: 'u_two',
      reason: 'spam',
      note: null,
      createdAt: NOW + 2,
    });

    const body = (await (await call('/v1/operator/hidden')).json()) as {
      posts: { id: string; reports: { reason: string; note: string | null }[] }[];
    };

    expect(body.posts).toHaveLength(1);
    expect(body.posts[0]?.id).toBe(post.id);
    expect(body.posts[0]?.reports.map((report) => report.reason)).toEqual(['harassment', 'spam']);
  });

  // Judging the content does not need to know who objected, and one row per
  // person already proves a count of three means three people.
  test('never reveals who reported', async () => {
    const post = await hidden();
    await putReport(bucket, {
      postId: post.id,
      reporterId: 'u_secret_reporter',
      reason: 'hate',
      note: null,
      createdAt: NOW + 1,
    });

    const raw = await (await call('/v1/operator/hidden')).text();

    expect(raw).not.toContain('u_secret_reporter');
    expect(raw).not.toContain('reporterId');
  });

  test('does not list posts that are still in circulation', async () => {
    await makePost('visible');

    const body = (await (await call('/v1/operator/hidden')).json()) as { posts: unknown[] };

    expect(body.posts).toEqual([]);
  });
});

describe('restoring', () => {
  test('puts the post back and clears the reports that buried it', async () => {
    const post = await hidden();
    await putReport(bucket, {
      postId: post.id,
      reporterId: 'u_one',
      reason: 'spam',
      note: null,
      createdAt: NOW + 1,
    });

    const response = await call(`/v1/operator/posts/${post.id}/restore`, { method: 'POST' });

    expect(response.status).toBe(200);
    expect((await getPost(bucket, post.id))?.hiddenAt).toBeNull();
    // Left in place, the same already-ruled-on reports would push the count back
    // over the threshold on the very next one and re-bury it.
    expect((await bucket.list({ prefix: `reports/${post.id}/`, limit: 100 })).objects).toEqual([]);
  });

  test('a restored post is a feed candidate again', async () => {
    const post = await hidden();
    await call(`/v1/operator/posts/${post.id}/restore`, { method: 'POST' });

    const listed = await bucket.list({ prefix: 'posts/', limit: 100, include: ['customMetadata'] });
    const entry = listed.objects.find((object) => object.key.includes(post.id));

    // `x === '1'` in customMetadata is what the candidate scan drops on.
    expect(entry?.customMetadata?.x).toBeUndefined();
  });

  test('refuses to restore a post that was never hidden', async () => {
    const post = await makePost('visible');
    expect((await call(`/v1/operator/posts/${post.id}/restore`, { method: 'POST' })).status).toBe(
      400
    );
  });

  test('404s on a post that is gone', async () => {
    const missing = createPostId(NOW);
    expect((await call(`/v1/operator/posts/${missing}/restore`, { method: 'POST' })).status).toBe(
      404
    );
  });

  test('400s on something that is not a post id', async () => {
    expect((await call('/v1/operator/posts/nonsense/restore', { method: 'POST' })).status).toBe(400);
  });
});

describe('removing for good', () => {
  test('takes the post and everything hanging off it', async () => {
    const post = await hidden(['宵夜']);
    await setReaction(bucket, post.id, 'u_reader', 'melt');
    await putReport(bucket, {
      postId: post.id,
      reporterId: 'u_one',
      reason: 'illegal',
      note: null,
      createdAt: NOW + 1,
    });

    expect((await call(`/v1/operator/posts/${post.id}`, { method: 'DELETE' })).status).toBe(204);

    expect(await getPost(bucket, post.id)).toBeNull();
    expect(await bucket.get(authorLinkKey('u_author', post.id))).toBeNull();
    expect((await bucket.list({ prefix: `reactions/${post.id}/`, limit: 100 })).objects).toEqual([]);
    expect((await bucket.list({ prefix: `reports/${post.id}/`, limit: 100 })).objects).toEqual([]);
    expect((await bucket.list({ prefix: 'topics/', limit: 100 })).objects).toEqual([]);
  });

  test('can remove a post that was never hidden', async () => {
    // Not everything actionable arrives through the report threshold.
    const post = await makePost('visible');
    expect((await call(`/v1/operator/posts/${post.id}`, { method: 'DELETE' })).status).toBe(204);
    expect(await getPost(bucket, post.id)).toBeNull();
  });
});
