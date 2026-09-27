// The subscription routes, over HTTP.
//
// Every read here is a request to somebody else's server in xrend's name, so
// the number of them is a property worth pinning: subscribing used to read the
// source twice server-side (once to check it, once more for the first ingest).

import { sourceId, type SourceRef } from '@repo/core';
import { afterEach, beforeEach, describe, expect, test, setSystemTime } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { spreadByHost } from '../src/fediverse/bootstrap';
import { ApiError, errorBody } from '../src/http';
import { sourceRoutes } from '../src/routes/sources';
import { issueToken } from '../src/session';
import { listSourcePosts } from '../src/storage/sources';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SECRET = 'test-secret';
const CAT: SourceRef = { kind: 'tag', host: 'klog.tw', tag: '貓' };

const realFetch = globalThis.fetch;
let fetches = 0;
let store: ReturnType<typeof createFakeStore>;
let env: Env;

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/v1/sources', sourceRoutes);
  return instance;
}

function executionContext() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext,
    settled: () => Promise.all(pending),
  };
}

beforeEach(() => {
  store = createFakeStore();
  env = { XREND_BUCKET: store.bucket, XREND_DB: store.db, SESSION_SECRET: SECRET };
  fetches = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    return new Response(
      JSON.stringify([
        {
          uri: 'https://klog.tw/users/someone/statuses/1',
          url: 'https://klog.tw/@someone/1',
          content: '<p>路邊的貓今天也很軟爛</p>',
          created_at: new Date().toISOString(),
          visibility: 'public',
          account: { acct: 'someone' },
          tags: [],
        },
      ]),
      { headers: { 'content-type': 'application/json' } }
    );
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
});

async function authorised(): Promise<Record<string, string>> {
  const user = await createUser(store, Date.now());
  const token = await issueToken(SECRET, user.id, user.tokenEpoch);
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

describe('subscribing', () => {
  test('reads the source once and ingests from that same read', async () => {
    const headers = await authorised();
    const { ctx, settled } = executionContext();

    const response = await app().request(
      '/v1/sources',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: CAT, category: 'cat_calories' }),
      },
      env,
      ctx
    );
    await settled();

    expect(response.status).toBe(201);
    expect(fetches).toBe(1);
    expect((await listSourcePosts(store, sourceId(CAT), 10)).postIds).toHaveLength(1);
  });

  test('one source’s detail reports its real post count, not 0', async () => {
    // A cat post, read back through a route that obeys 宵夜模式: pinned to
    // Taipei midday so the assertion is about the count, not about the hour
    // the suite happens to run.
    setSystemTime(new Date('2026-08-05T04:00:00Z'));
    const headers = await authorised();
    const { ctx, settled } = executionContext();
    await app().request(
      '/v1/sources',
      { method: 'POST', headers, body: JSON.stringify({ source: CAT, category: 'cat_calories' }) },
      env,
      ctx
    );
    await settled();

    const response = await app().request(
      `/v1/sources/${encodeURIComponent(sourceId(CAT))}/posts`,
      { method: 'GET' },
      env
    );
    const body = (await response.json()) as { source: { postCount: number }; posts: unknown[] };
    expect(response.status).toBe(200);
    expect(body.source.postCount).toBe(1);
    expect(body.posts).toHaveLength(1);
  });
});

describe('spreading a round across hosts', () => {
  test('never puts two requests to one host back to back when it can avoid it', () => {
    const job = (host: string, n: number) => ({ ref: { kind: 'tag', host, tag: `${n}` } as SourceRef, n });
    const spread = spreadByHost([
      job('matters.town', 1),
      job('matters.town', 2),
      job('matters.town', 3),
      job('klog.tw', 4),
      job('g0v.social', 5),
    ]);
    expect(spread.map((entry) => entry.n)).toEqual([1, 4, 5, 2, 3]);
  });
});
