// 「登出所有裝置」, end to end.
//
// The unit-level guarantee (you cannot edit the epoch inside a signed token) is
// in session.test.ts. What matters here is the other half: that bumping the
// stored epoch actually turns previously-valid tokens away at `requireSession`.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { issueToken, requireSession } from '../src/session';
import { userKey } from '../src/storage/keys';
import { bumpTokenEpoch, createUser, getUser } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';

const SECRET = 'test-secret';
const NOW = Date.parse('2026-08-03T06:00:00Z');

let bucket: ReturnType<typeof createFakeBucket>;

/** One guarded route, so the only thing under test is the middleware. */
function guardedApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  app.get('/guarded', requireSession, (c) => c.json({ userId: c.var.userId }));
  return app;
}

const env = (): Env => ({ XREND_BUCKET: bucket, SESSION_SECRET: SECRET }) as Env;

async function callWith(token: string): Promise<Response> {
  return guardedApp().request('/guarded', { headers: { authorization: `Bearer ${token}` } }, env());
}

beforeEach(() => {
  bucket = createFakeBucket();
});

describe('requireSession', () => {
  test('accepts a token whose epoch matches the account', async () => {
    const user = await createUser(bucket, NOW, 'u_me');
    const token = await issueToken(SECRET, user.id, user.tokenEpoch);

    const response = await callWith(token);

    expect(response.status).toBe(200);
    expect((await response.json()) as unknown).toEqual({ userId: 'u_me' });
  });

  test('rejects a token for an account that no longer exists', async () => {
    // Never created — a stateless HMAC verifies fine for a user who is gone.
    const token = await issueToken(SECRET, 'u_deleted', 0);

    expect((await callWith(token)).status).toBe(401);
  });

  // The reason this feature exists: a phone you cannot get back holds a token
  // that would otherwise work forever.
  test('a token minted before a revoke stops working', async () => {
    const user = await createUser(bucket, NOW, 'u_me');
    const lostPhone = await issueToken(SECRET, user.id, user.tokenEpoch);
    expect((await callWith(lostPhone)).status).toBe(200);

    await bumpTokenEpoch(bucket, 'u_me');

    expect((await callWith(lostPhone)).status).toBe(401);
  });

  test('the token minted by the revoke itself keeps working', async () => {
    await createUser(bucket, NOW, 'u_me');
    const epoch = await bumpTokenEpoch(bucket, 'u_me');
    expect(epoch).toBe(1);

    const replacement = await issueToken(SECRET, 'u_me', epoch!);

    expect((await callWith(replacement)).status).toBe(200);
  });

  test('revoking twice invalidates the token the first revoke handed out', async () => {
    await createUser(bucket, NOW, 'u_me');
    const first = await issueToken(SECRET, 'u_me', (await bumpTokenEpoch(bucket, 'u_me'))!);
    const second = await issueToken(SECRET, 'u_me', (await bumpTokenEpoch(bucket, 'u_me'))!);

    expect((await callWith(first)).status).toBe(401);
    expect((await callWith(second)).status).toBe(200);
  });

  test('bumping a missing account reports null rather than creating one', async () => {
    expect(await bumpTokenEpoch(bucket, 'u_nobody')).toBeNull();
    expect(await getUser(bucket, 'u_nobody')).toBeNull();
  });

  // Records written before `tokenEpoch` existed read back as 0, which is the
  // epoch their tokens were signed under. Anything else would sign every
  // existing session out on deploy.
  test('an account record written before tokenEpoch existed still works', async () => {
    await bucket.put(userKey('u_old'), JSON.stringify({ id: 'u_old', createdAt: NOW }), {
      httpMetadata: { contentType: 'application/json' },
    });

    expect((await getUser(bucket, 'u_old'))?.tokenEpoch).toBe(0);
    expect((await callWith(await issueToken(SECRET, 'u_old', 0))).status).toBe(200);
  });

  test('a legacy record can still be revoked', async () => {
    await bucket.put(userKey('u_old'), JSON.stringify({ id: 'u_old', createdAt: NOW }), {
      httpMetadata: { contentType: 'application/json' },
    });
    const legacy = await issueToken(SECRET, 'u_old', 0);

    expect(await bumpTokenEpoch(bucket, 'u_old')).toBe(1);
    expect((await callWith(legacy)).status).toBe(401);
  });
});
