import { CandidateResponseSchema, analyzeHeat, feedModeAt, sourceId } from '@repo/core';
import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { feedRoutes } from '../src/routes/feed';
import { issueToken } from '../src/session';
import { createPostId, putPost, type StoredPost } from '../src/storage/posts';
import { subscribe } from '../src/storage/sources';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SESSION_SECRET = 'test-secret';

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json(errorBody(error.code, error.message), error.status);
    }
    throw error;
  });
  instance.route('/v1/feed', feedRoutes);
  return instance;
}

function bindings(store: ReturnType<typeof createFakeStore>, overrides: Partial<Env> = {}): Env {
  return {
    XREND_BUCKET: store.bucket,
    XREND_DB: store.db,
    SESSION_SECRET,
    ...overrides,
  };
}

function post(createdAt = Date.now(), overrides: Partial<StoredPost> = {}): StoredPost {
  const text = '今天的滷肉飯有點鹹，但還是吃完了';
  return {
    id: createPostId(createdAt),
    authorId: 'u_writer',
    text,
    originalText: null,
    category: 'food_treaty',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt,
    topics: [],
    remote: null,
    ...overrides,
  };
}

function updateAfterCandidateQuery(
  db: D1Database,
  update: string,
  values: readonly unknown[]
): () => boolean {
  const prepare = db.prepare.bind(db);
  let updated = false;

  const wrap = (statement: D1PreparedStatement, candidateQuery: boolean): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, property, receiver) {
        if (property === 'bind') {
          return (...values: unknown[]) => wrap(target.bind(...values), candidateQuery);
        }
        if (property === 'all' && candidateQuery) {
          return async () => {
            const result = await target.all();
            if (!updated) {
              updated = true;
              await prepare(update)
                .bind(...values)
                .run();
            }
            return result;
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

  db.prepare = ((query: string) =>
    wrap(prepare(query), query.includes('candidate-supply-query'))) as D1Database['prepare'];
  return () => updated;
}

function hideAfterCandidateQuery(db: D1Database, postId: string): () => boolean {
  return updateAfterCandidateQuery(db, 'UPDATE posts SET hidden_at = ? WHERE id = ?', [
    Date.now(),
    postId,
  ]);
}

function observedStore() {
  const store = createFakeStore();
  const sql: string[] = [];
  let r2Operations = 0;
  const prepare = store.db.prepare.bind(store.db);
  store.db.prepare = ((query: string) => {
    sql.push(query);
    return prepare(query);
  }) as D1Database['prepare'];

  store.bucket = new Proxy(store.bucket, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (['get', 'head', 'list', 'put', 'delete'].includes(String(property))) {
          r2Operations += 1;
        }
        return (value as (...values: unknown[]) => unknown).apply(target, args);
      };
    },
  });

  return Object.assign(store, {
    observations: {
      sql: () => [...sql],
      r2Operations: () => r2Operations,
      reset: () => {
        sql.length = 0;
        r2Operations = 0;
      },
    },
  });
}

describe('POST /v1/feed/candidates', () => {
  test('returns a schema-valid guest supply through the public HTTP route', async () => {
    const store = createFakeStore();
    const supplied = post();
    await putPost(store, supplied);

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ need: { explore: 1 } }),
      },
      bindings(store)
    );

    expect(response.status).toBe(200);
    const raw = await response.json<Record<string, unknown>>();
    expect('ranker' in raw).toBe(false);
    const body = v.parse(CandidateResponseSchema, raw);
    expect(body.mode).toBe(feedModeAt(new Date(body.generatedAt)));
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]).toMatchObject({
      post: { id: supplied.id, text: supplied.text },
      deliveryReasons: [{ kind: 'explore' }],
    });
  });

  test('a guest has exhausted following and receives only operator preset channels', async () => {
    const store = createFakeStore();
    const now = Date.now();
    const accountActor = {
      kind: 'actor',
      host: 'matters.town',
      user: 'hi176',
    } as const;
    const preset = { kind: 'tag', host: 'klog.tw', tag: '貓' } as const;
    const otherTag = {
      kind: 'tag',
      host: 'social.slat.org',
      tag: '甜點',
    } as const;

    await createUser(store, now, 'u_signed_in');
    await subscribe(store, 'u_signed_in', accountActor, 'soft_daily', now);
    const actorPost = post(now, { sourceId: sourceId(accountActor) });
    const presetPost = post(now - 1_000, { sourceId: sourceId(preset) });
    const otherPost = post(now - 2_000, { sourceId: sourceId(otherTag) });
    await Promise.all([
      putPost(store, actorPost),
      putPost(store, presetPost),
      putPost(store, otherPost),
    ]);

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          need: { following: 5, channels: 5, explore: 0 },
        }),
      },
      bindings(store, {
        FEDIVERSE_SOURCES: JSON.stringify([
          { host: preset.host, tag: preset.tag, category: 'cat_calories' },
        ]),
      })
    );

    expect(response.status).toBe(200);
    const body = v.parse(CandidateResponseSchema, await response.json());
    expect(body.exhausted.following).toBe(true);
    expect(body.cursor.following).toBeNull();
    expect(body.candidates.map((candidate) => candidate.post.id)).toEqual([presetPost.id]);
    expect(body.candidates.map((candidate) => candidate.deliveryReasons)).toEqual([
      [{ kind: 'subscribed_source', sourceId: sourceId(preset) }],
    ]);
  });

  test('an authenticated post supplied by following and explore has one body and both reasons', async () => {
    const store = createFakeStore();
    const now = Date.now();
    const actor = {
      kind: 'actor',
      host: 'matters.town',
      user: 'hi176',
    } as const;
    const user = await createUser(store, now, 'u_reader');
    await subscribe(store, user.id, actor, 'soft_daily', now);
    const supplied = post(now, {
      authorId: 'remote:@someone@elsewhere.example',
      sourceId: sourceId(actor),
      remote: {
        objectId: 'https://elsewhere.example/objects/1',
        handle: '@someone@elsewhere.example',
        host: 'elsewhere.example',
        url: 'https://elsewhere.example/@someone/1',
      },
    });
    await putPost(store, supplied);
    const token = await issueToken(SESSION_SECRET, user.id, user.tokenEpoch);

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          need: { following: 1, channels: 0, explore: 1 },
        }),
      },
      bindings(store)
    );

    expect(response.status).toBe(200);
    const body = v.parse(CandidateResponseSchema, await response.json());
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]?.post.id).toBe(supplied.id);
    expect(body.candidates[0]?.deliveryReasons).toEqual([
      { kind: 'following', label: '@hi176@matters.town' },
      { kind: 'explore' },
    ]);
  });

  test('one body carries every actor and tag source that actually acquired it', async () => {
    const store = createFakeStore();
    const now = Date.now();
    const actor = {
      kind: 'actor',
      host: 'matters.town',
      user: 'hi176',
    } as const;
    const cat = { kind: 'tag', host: 'klog.tw', tag: '貓' } as const;
    const daily = { kind: 'tag', host: 'klog.tw', tag: '日常' } as const;
    const user = await createUser(store, now, 'u_reader');
    await subscribe(store, user.id, actor, 'soft_daily', now);
    await subscribe(store, user.id, cat, 'cat_calories', now);
    await subscribe(store, user.id, daily, 'soft_daily', now);
    const supplied = post(now, { sourceId: sourceId(actor) });
    await putPost(store, supplied);
    await putPost(store, { ...supplied, sourceId: sourceId(cat) });
    await putPost(store, { ...supplied, sourceId: sourceId(daily) });
    const token = await issueToken(SESSION_SECRET, user.id, user.tokenEpoch);

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          need: { following: 1, channels: 1, explore: 1 },
        }),
      },
      bindings(store)
    );

    expect(response.status).toBe(200);
    const body = v.parse(CandidateResponseSchema, await response.json());
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]?.post.id).toBe(supplied.id);
    expect(body.candidates[0]?.deliveryReasons).toEqual(
      expect.arrayContaining([
        { kind: 'following', label: '@hi176@matters.town' },
        { kind: 'subscribed_source', sourceId: sourceId(cat) },
        { kind: 'subscribed_source', sourceId: sourceId(daily) },
        { kind: 'explore' },
      ])
    );
    expect(body.candidates[0]?.deliveryReasons).toHaveLength(4);
  });

  test('rejects a forbidden request field with the standard envelope and its path', async () => {
    const store = createFakeStore();
    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ need: { explore: 1 }, cupId: 'cup_daily' }),
      },
      bindings(store)
    );

    expect(response.status).toBe(400);
    expect((await response.json()) as unknown).toEqual({
      error: {
        code: 'invalid_request',
        message: expect.stringContaining('cupId'),
      },
    });
  });

  test('rejects an empty policy cursor at the HTTP boundary', async () => {
    const store = createFakeStore();
    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cursor: { policy: '' } }),
      },
      bindings(store)
    );

    expect(response.status).toBe(400);
  });

  test('rejects a supplied invalid token instead of downgrading it to guest', async () => {
    const store = createFakeStore();
    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer not-a-session',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ need: { explore: 1 } }),
      },
      bindings(store)
    );

    expect(response.status).toBe(401);
    expect((await response.json()) as unknown).toMatchObject({
      error: { code: 'unauthorized' },
    });
  });

  test('uses the existing feed limiter for candidate syncs', async () => {
    const store = createFakeStore();
    const keys: string[] = [];
    const limiter: RateLimit = {
      async limit({ key }) {
        keys.push(key);
        return { success: false };
      },
    };
    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '203.0.113.42',
          'content-type': 'application/json',
        },
        body: '{}',
      },
      bindings(store, { FEED_RATE_LIMITER: limiter })
    );

    expect(response.status).toBe(429);
    expect(keys).toEqual(['ip:203.0.113.42']);
  });

  test('rechecks visibility in the body query when a post is hidden after candidate supply', async () => {
    const store = createFakeStore();
    const supplied = post();
    await putPost(store, supplied);
    const wasHidden = hideAfterCandidateQuery(store.db, supplied.id);

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ need: { explore: 1 } }),
      },
      bindings(store)
    );

    expect(response.status).toBe(200);
    expect(wasHidden()).toBe(true);
    const body = v.parse(CandidateResponseSchema, await response.json());
    expect(body.candidates).toEqual([]);
  });

  test('an eviction between candidate and body queries is omitted without an R2 read', async () => {
    const store = observedStore();
    const supplied = post();
    await putPost(store, supplied);
    const wasEvicted = updateAfterCandidateQuery(
      store.db,
      'UPDATE posts SET text = NULL, original_text = NULL WHERE id = ?',
      [supplied.id]
    );
    store.observations.reset();

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ need: { explore: 1 } }),
      },
      bindings(store)
    );

    expect(response.status).toBe(200);
    expect(wasEvicted()).toBe(true);
    const body = v.parse(CandidateResponseSchema, await response.json());
    expect(body.candidates).toEqual([]);
    expect(store.observations.r2Operations()).toBe(0);
  });

  test('an authenticated sync uses only auth, candidate and body D1 statements and no R2', async () => {
    const store = observedStore();
    const now = Date.now();
    const user = await createUser(store, now, 'u_metered');
    await putPost(store, post(now));
    const token = await issueToken(SESSION_SECRET, user.id, user.tokenEpoch);
    store.observations.reset();

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ need: { explore: 1 } }),
      },
      bindings(store)
    );

    expect(response.status).toBe(200);
    const statements = store.observations.sql();
    expect(statements).toHaveLength(3);
    // The session's account read also carries the subscription (spec §3.7):
    // a LEFT JOIN on this one statement, not a fourth.
    expect(
      statements.filter((sql) => sql.includes('FROM users u LEFT JOIN subscriptions s'))
    ).toHaveLength(1);
    expect(statements.filter((sql) => sql.includes('candidate-supply-query'))).toHaveLength(1);
    expect(statements.filter((sql) => sql.includes('GROUP BY p.id'))).toHaveLength(1);
    expect(store.observations.r2Operations()).toBe(0);
  });

  test('an empty guest sync skips the body statement', async () => {
    const store = observedStore();
    store.observations.reset();

    const response = await app().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
      bindings(store)
    );

    expect(response.status).toBe(200);
    const statements = store.observations.sql();
    expect(statements).toHaveLength(1);
    expect(statements.some((sql) => sql.includes('GROUP BY p.id'))).toBe(false);
    expect(store.observations.r2Operations()).toBe(0);
  });
});
