import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { limitAuthCeremonies, limitPostWrites } from '../src/middleware/rate-limit';
import { authRoutes } from '../src/routes/auth';
import { moderationRoutes } from '../src/routes/moderation';
import { postRoutes } from '../src/routes/posts';
import { searchRoutes } from '../src/routes/search';
import { issueToken } from '../src/session';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

function createFakeRateLimiter(success = true): RateLimit & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      return { success };
    },
  };
}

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

describe('rate limiting middleware', () => {
  test('authenticated actions use the session user id as the key', async () => {
    const limiter = createFakeRateLimiter();
    const app = new Hono<AppBindings>();
    app.use('*', async (c, next) => {
      c.set('userId', 'u_123');
      await next();
    });
    app.post('/write', limitPostWrites, (c) => c.json({ ok: true }));

    const response = await app.request('/write', { method: 'POST' }, env({
      POSTS_RATE_LIMITER: limiter,
    }));

    expect(response.status).toBe(200);
    expect(limiter.keys).toEqual(['u_123']);
  });

  test('a rejected request uses the existing rate_limited error envelope', async () => {
    const limiter = createFakeRateLimiter(false);
    const app = createApiApp();
    app.use('*', async (c, next) => {
      c.set('userId', 'u_123');
      await next();
    });
    app.post('/write', limitPostWrites, (c) => c.json({ ok: true }));
    const response = await app.request('/write', { method: 'POST' }, env({
      POSTS_RATE_LIMITER: limiter,
    }));

    expect(response.status).toBe(429);
    expect(await response.json<{ error: { code: string; message: string } }>()).toEqual({
      error: { code: 'rate_limited', message: '不用急，稍等一下再試就好。' },
    });
  });

  test('allows the request when the platform binding is absent', async () => {
    const app = new Hono<AppBindings>();
    app.use('*', async (c, next) => {
      c.set('userId', 'u_123');
      await next();
    });
    app.post('/write', limitPostWrites, (c) => c.json({ ok: true }));

    const response = await app.request('/write', { method: 'POST' }, env());

    expect(response.status).toBe(200);
    expect(await response.json<{ ok: boolean }>()).toEqual({ ok: true });
  });

  test('unauthenticated ceremonies use Cloudflare connecting IP as the key', async () => {
    const limiter = createFakeRateLimiter();
    const app = new Hono<AppBindings>();
    app.post('/auth', limitAuthCeremonies, (c) => c.json({ ok: true }));

    const response = await app.request(
      '/auth',
      { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.42' } },
      env({ AUTH_RATE_LIMITER: limiter })
    );

    expect(response.status).toBe(200);
    expect(limiter.keys).toEqual(['203.0.113.42']);
  });

  test('allows direct local auth requests that have no Cloudflare IP header', async () => {
    const limiter = createFakeRateLimiter();
    const app = new Hono<AppBindings>();
    app.post('/auth', limitAuthCeremonies, (c) => c.json({ ok: true }));

    const response = await app.request('/auth', { method: 'POST' }, env({
      AUTH_RATE_LIMITER: limiter,
    }));

    expect(response.status).toBe(200);
    expect(limiter.keys).toHaveLength(0);
  });

  test('covered authenticated routes reach their independent limiters', async () => {
    const posts = createFakeRateLimiter(false);
    const reactions = createFakeRateLimiter(false);
    const reports = createFakeRateLimiter(false);
    const searches = createFakeRateLimiter(false);
    const app = createApiApp();
    app.route('/v1/moderation', moderationRoutes);
    app.route('/v1/posts', postRoutes);
    app.route('/v1/search', searchRoutes);

    // The account has to exist: `requireSession` reads it to check the token's
    // epoch, and it runs before any of these limiters.
    const store = createFakeStore();
    const user = await createUser(store, Date.parse('2026-08-03T06:00:00Z'), 'u_covered');

    const token = await issueToken('test-secret', user.id, user.tokenEpoch);
    const authorization = { authorization: `Bearer ${token}` };
    const bindings = env({
      XREND_BUCKET: store.bucket,
      XREND_DB: store.db,
      POSTS_RATE_LIMITER: posts,
      REACTIONS_RATE_LIMITER: reactions,
      REPORTS_RATE_LIMITER: reports,
      SEARCH_RATE_LIMITER: searches,
    });

    expect(
      (await app.request('/v1/posts', { method: 'POST', headers: authorization }, bindings)).status
    ).toBe(429);
    expect(
      (
        await app.request('/v1/posts/post-id/reaction', {
          method: 'PUT',
          headers: authorization,
        }, bindings)
      ).status
    ).toBe(429);
    expect(
      (
        await app.request('/v1/moderation/reports', {
          method: 'POST',
          headers: authorization,
        }, bindings)
      ).status
    ).toBe(429);
    expect(
      (
        await app.request('/v1/search?q=%E6%B0%B4%E8%B1%9A', {
          method: 'GET',
          headers: authorization,
        }, bindings)
      ).status
    ).toBe(429);
    expect(
      (
        await app.request('/v1/search', {
          method: 'POST',
          headers: authorization,
        }, bindings)
      ).status
    ).toBe(429);

    expect(posts.keys).toEqual(['u_covered']);
    expect(reactions.keys).toEqual(['u_covered']);
    expect(reports.keys).toEqual(['u_covered']);
    // Search is reachable by guests, so its limiter keys on the viewer rather
    // than on `userId`, and namespaces account ids apart from IPs.
    expect(searches.keys).toEqual(['u:u_covered', 'u:u_covered']);
  });

  test('every unauthenticated auth ceremony family is IP-limited', async () => {
    const limiter = createFakeRateLimiter(false);
    const app = createApiApp();
    app.route('/v1/auth', authRoutes);
    const headers = { 'CF-Connecting-IP': '203.0.113.42' };
    const bindings = env({ AUTH_RATE_LIMITER: limiter });

    expect(
      (
        await app.request('/v1/auth/passkey/login/options', {
          method: 'POST',
          headers,
        }, bindings)
      ).status
    ).toBe(429);
    expect(
      (await app.request('/v1/auth/apple', { method: 'POST', headers }, bindings)).status
    ).toBe(429);
    expect((await app.request('/v1/auth/dev', { method: 'POST', headers }, bindings)).status).toBe(
      429
    );

    expect(limiter.keys).toEqual(['203.0.113.42', '203.0.113.42', '203.0.113.42']);
  });
});
