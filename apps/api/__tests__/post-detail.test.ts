// `GET /v1/posts/:id` runs the same public-view check as every list. Reading
// by id used to skip it, which made the id a way around 暴力模式's opt-in, the
// report queue and a viewer's own block list.

import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { postRoutes } from '../src/routes/posts';
import { issueToken } from '../src/session';
import { blockUser } from '../src/storage/moderation';
import { createPostId, hidePost, putPost, type StoredPost } from '../src/storage/posts';
import { createUser, setViolentMode } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SECRET = 'test-secret';
const NOW = Date.parse('2026-08-04T06:00:00Z');

let store: ReturnType<typeof createFakeStore>;

beforeEach(() => {
  store = createFakeStore();
});

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/v1/posts', postRoutes);
  return instance;
}

const env = (): Env =>
  ({ XREND_BUCKET: store.bucket, XREND_DB: store.db, SESSION_SECRET: SECRET }) as Env;

async function viewer(id: string): Promise<string> {
  const user = await createUser(store, NOW, id);
  return issueToken(SECRET, user.id, user.tokenEpoch);
}

function post(authorId: string, overrides: Partial<StoredPost> = {}): StoredPost {
  const text = '今天的便當有滷蛋，很不錯';
  return {
    id: createPostId(NOW),
    authorId,
    text,
    originalText: null,
    category: 'food_treaty',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt: NOW,
    topics: [],
    ...overrides,
  };
}

async function read(id: string, token: string) {
  return app().request(
    `/v1/posts/${id}`,
    { method: 'GET', headers: { authorization: `Bearer ${token}` } },
    env()
  );
}

describe('GET /v1/posts/:id', () => {
  test('returns an ordinary post', async () => {
    const token = await viewer('u_reader');
    const ordinary = post('u_author');
    await putPost(store, ordinary);

    const res = await read(ordinary.id, token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { id: string }).id).toBe(ordinary.id);
  });

  test('a raw post is a 404 for an account without 暴力模式', async () => {
    const token = await viewer('u_reader');
    const raw = post('r_someone', { raw: true });
    await putPost(store, raw);

    expect((await read(raw.id, token)).status).toBe(404);
  });

  test('a raw post is readable once the account opted in', async () => {
    const token = await viewer('u_reader');
    await setViolentMode(store, 'u_reader', true);
    const raw = post('r_someone', { raw: true });
    await putPost(store, raw);

    expect((await read(raw.id, token)).status).toBe(200);
  });

  test('a post by an author the viewer blocked is a 404', async () => {
    const token = await viewer('u_reader');
    await createUser(store, NOW, 'u_author');
    const blocked = post('u_author');
    await putPost(store, blocked);
    await blockUser(store, 'u_reader', 'u_author', NOW);

    expect((await read(blocked.id, token)).status).toBe(404);
  });

  test('a hidden post is a 404 for everyone but its author', async () => {
    const readerToken = await viewer('u_reader');
    const authorToken = await viewer('u_author');
    const hidden = post('u_author');
    await putPost(store, hidden);
    await hidePost(store, hidden, NOW);

    expect((await read(hidden.id, readerToken)).status).toBe(404);

    const own = await read(hidden.id, authorToken);
    expect(own.status).toBe(200);
    expect(((await own.json()) as { hidden?: boolean }).hidden).toBe(true);
  });
});
