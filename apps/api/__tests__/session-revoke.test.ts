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
import { bumpTokenEpoch, createUser, getUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SECRET = 'test-secret';
const NOW = Date.parse('2026-08-03T06:00:00Z');

let store: ReturnType<typeof createFakeStore>;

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

const env = (): Env =>
  ({ XREND_BUCKET: store.bucket, XREND_DB: store.db, SESSION_SECRET: SECRET }) as Env;

async function callWith(token: string): Promise<Response> {
  return guardedApp().request('/guarded', { headers: { authorization: `Bearer ${token}` } }, env());
}

beforeEach(() => {
  store = createFakeStore();
});

describe('requireSession', () => {
  test('accepts a token whose epoch matches the account', async () => {
    const user = await createUser(store, NOW, 'u_me');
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
    const user = await createUser(store, NOW, 'u_me');
    const lostPhone = await issueToken(SECRET, user.id, user.tokenEpoch);
    expect((await callWith(lostPhone)).status).toBe(200);

    await bumpTokenEpoch(store, 'u_me');

    expect((await callWith(lostPhone)).status).toBe(401);
  });

  test('the token minted by the revoke itself keeps working', async () => {
    await createUser(store, NOW, 'u_me');
    const epoch = await bumpTokenEpoch(store, 'u_me');
    expect(epoch).toBe(1);

    const replacement = await issueToken(SECRET, 'u_me', epoch!);

    expect((await callWith(replacement)).status).toBe(200);
  });

  test('revoking twice invalidates the token the first revoke handed out', async () => {
    await createUser(store, NOW, 'u_me');
    const first = await issueToken(SECRET, 'u_me', (await bumpTokenEpoch(store, 'u_me'))!);
    const second = await issueToken(SECRET, 'u_me', (await bumpTokenEpoch(store, 'u_me'))!);

    expect((await callWith(first)).status).toBe(401);
    expect((await callWith(second)).status).toBe(200);
  });

  test('bumping a missing account reports null rather than creating one', async () => {
    expect(await bumpTokenEpoch(store, 'u_nobody')).toBeNull();
    expect(await getUser(store, 'u_nobody')).toBeNull();
  });

  // Records written before `tokenEpoch` existed read back as 0, which is the
  // epoch their tokens were signed under. Anything else would sign every
  // existing session out on deploy.
  /**
   * A row written before `token_epoch` existed, i.e. one that never set it.
   *
   * The column's `NOT NULL DEFAULT 0` is what makes this a non-event now — but
   * it is the same hazard the R2 version had, where a missing field read as
   * `undefined` and compared unequal to every token's claim. Getting it wrong
   * in either storage signs everybody out on one deploy, so the test stays.
   */
  async function insertLegacyUser(id: string): Promise<void> {
    await store.db
      .prepare('INSERT INTO users (id, username, created_at) VALUES (?, ?, ?)')
      .bind(id, id.replace(/^u_/, 'u'), NOW)
      .run();
  }

  test('an account row written before token_epoch existed still works', async () => {
    await insertLegacyUser('u_old');

    expect((await getUser(store, 'u_old'))?.tokenEpoch).toBe(0);
    expect((await callWith(await issueToken(SECRET, 'u_old', 0))).status).toBe(200);
  });

  test('a legacy row can still be revoked', async () => {
    await insertLegacyUser('u_old');
    const legacy = await issueToken(SECRET, 'u_old', 0);

    expect(await bumpTokenEpoch(store, 'u_old')).toBe(1);
    expect((await callWith(legacy)).status).toBe(401);
  });
});
