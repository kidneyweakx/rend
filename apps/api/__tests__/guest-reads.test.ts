// Guest mode: reading without an account.
//
// The whole feature turns on one distinction — *no* credential is a guest, a
// *bad* credential is still a 401 — so that is what most of this file is about.

import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { feedRoutes } from '../src/routes/feed';
import { searchRoutes } from '../src/routes/search';
import { topicRoutes } from '../src/routes/topics';
import { issueToken, optionalSession } from '../src/session';
import { bumpTokenEpoch, createUser, deleteUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const env = (overrides: Partial<Env> = {}): Env => {
  const store = createFakeStore();
  return {
    XREND_BUCKET: store.bucket,
    XREND_DB: store.db,
    SESSION_SECRET: 'test-secret',
    ...overrides,
  };
};

function createApiApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json(errorBody(error.code, error.message), error.status);
    }
    throw error;
  });
  return app;
}

function readApp(): Hono<AppBindings> {
  const app = createApiApp();
  app.route('/v1/feed', feedRoutes);
  app.route('/v1/topics', topicRoutes);
  app.route('/v1/search', searchRoutes);
  return app;
}

describe('guest reads', () => {
  test('the candidate supply is readable with no Authorization header', async () => {
    const response = await readApp().request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ need: { explore: 1 } }),
      },
      env()
    );
    expect(response.status).toBe(200);
  });

  test('the server-ranked feed is gone: 410 with the standard error envelope', async () => {
    const response = await readApp().request('/v1/feed', { method: 'GET' }, env());
    expect(response.status).toBe(410);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('gone');
    expect(body.error.message).toContain('POST /v1/feed/candidates');
  });

  test('topics and search are readable with no Authorization header', async () => {
    const app = readApp();
    const bindings = env();

    expect((await app.request('/v1/topics', { method: 'GET' }, bindings)).status).toBe(200);
    expect(
      (await app.request('/v1/search?q=%E6%B0%B4%E8%B1%9A', { method: 'GET' }, bindings)).status
    ).toBe(200);
  });

  /**
   * The route parameter arrives decoded. Decoding it again made a literal `%`
   * a URIError, i.e. a 500 for what is at worst an unusable topic name — the
   * topic check decides that, not the decoder.
   */
  test('a topic is decoded once, so a percent sign is never a crash', async () => {
    const app = readApp();
    const bindings = env();

    expect((await app.request('/v1/topics/%E8%B2%93', { method: 'GET' }, bindings)).status).toBe(
      200
    );
    const percent = await app.request('/v1/topics/%25', { method: 'GET' }, bindings);
    expect(percent.status).toBeLessThan(500);
    const trailing = await app.request('/v1/topics/%E8%B2%93%25', { method: 'GET' }, bindings);
    expect(trailing.status).toBeLessThan(500);
  });

  test('a guest gets no viewer reaction and no block list', async () => {
    const app = createApiApp();
    app.use('*', optionalSession);
    app.get('/who', (c) => c.json({ viewerId: c.var.viewerId }));

    const response = await app.request('/who', { method: 'GET' }, env());
    expect((await response.json()) as unknown).toEqual({ viewerId: null });
  });

  test('a valid token still identifies the viewer', async () => {
    const store = createFakeStore();
    const user = await createUser(store, Date.now());
    const token = await issueToken('test-secret', user.id, user.tokenEpoch);

    const app = createApiApp();
    app.use('*', optionalSession);
    app.get('/who', (c) => c.json({ viewerId: c.var.viewerId }));

    const response = await app.request(
      '/who',
      { method: 'GET', headers: { authorization: `Bearer ${token}` } },
      env({ XREND_BUCKET: store.bucket, XREND_DB: store.db })
    );
    expect((await response.json()) as unknown).toEqual({ viewerId: user.id });
  });

  // The three ways a presented token can be bad. None of them may quietly
  // become a guest read: a device whose session was revoked has to find out.

  test('a garbage token is rejected rather than treated as a guest', async () => {
    const app = createApiApp();
    app.use('*', optionalSession);
    app.get('/who', (c) => c.json({ viewerId: c.var.viewerId }));

    const response = await app.request(
      '/who',
      { method: 'GET', headers: { authorization: 'Bearer not-a-real-token' } },
      env()
    );
    expect(response.status).toBe(401);
  });

  test('a token for a deleted account is rejected, not downgraded to guest', async () => {
    const store = createFakeStore();
    const user = await createUser(store, Date.now());
    const token = await issueToken('test-secret', user.id, user.tokenEpoch);
    await deleteUser(store, user.id);

    const app = createApiApp();
    app.use('*', optionalSession);
    app.get('/who', (c) => c.json({ viewerId: c.var.viewerId }));

    const response = await app.request(
      '/who',
      { method: 'GET', headers: { authorization: `Bearer ${token}` } },
      env({ XREND_BUCKET: store.bucket, XREND_DB: store.db })
    );
    expect(response.status).toBe(401);
  });

  test('a token revoked by 登出其他裝置 is rejected, not downgraded to guest', async () => {
    const store = createFakeStore();
    const user = await createUser(store, Date.now());
    const token = await issueToken('test-secret', user.id, user.tokenEpoch);

    // Sign out everywhere: the stored epoch moves on, so the token above is spent.
    await bumpTokenEpoch(store, user.id);

    const app = createApiApp();
    app.use('*', optionalSession);
    app.get('/who', (c) => c.json({ viewerId: c.var.viewerId }));

    const response = await app.request(
      '/who',
      { method: 'GET', headers: { authorization: `Bearer ${token}` } },
      env({ XREND_BUCKET: store.bucket, XREND_DB: store.db })
    );
    expect(response.status).toBe(401);
  });
});
