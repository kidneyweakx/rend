// Renaming a credential, through the route.
//
// The storage half is in auth-credentials.test.ts. What matters here is the
// part a client can reach: whose credentials you may rename (only your own),
// and that the answer describes what was actually stored rather than what was
// sent — the server trims, and a blank name means *unnamed*, not "".

import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { authRoutes } from '../src/routes/auth';
import { issueToken } from '../src/session';
import { listCredentials, putAppleLink, putPasskey } from '../src/storage/credentials';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SECRET = 'test-secret';
const NOW = Date.parse('2026-08-03T06:00:00Z');

let store: ReturnType<typeof createFakeStore>;

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/v1/auth', authRoutes);
  return instance;
}

const env = (): Env =>
  ({ XREND_BUCKET: store.bucket, XREND_DB: store.db, SESSION_SECRET: SECRET }) as Env;

async function signIn(userId: string): Promise<string> {
  const user = await createUser(store, NOW, userId);
  return issueToken(SECRET, user.id, user.tokenEpoch);
}

async function addPasskey(userId: string, credentialId: string, label: string | null = 'iPhone') {
  await putPasskey(store.bucket, {
    credentialId,
    userId,
    publicKey: 'cHVibGlj',
    counter: 0,
    transports: ['internal'],
    label,
    createdAt: NOW,
  });
}

async function rename(id: string, token: string, body: unknown): Promise<Response> {
  return app().request(
    `/v1/auth/credentials/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    env()
  );
}

interface ListBody {
  credentials: { id: string; label: string | null }[];
}

beforeEach(() => {
  store = createFakeStore();
});

describe('PATCH /v1/auth/credentials/:id', () => {
  test('renames the credential and answers with the whole list', async () => {
    const token = await signIn('u_me');
    await addPasskey('u_me', 'cred-one');
    await addPasskey('u_me', 'cred-two', '平板');

    const response = await rename('cred-one', token, { label: '工作機' });

    expect(response.status).toBe(200);
    const body = (await response.json()) as ListBody;
    expect(body.credentials.map((entry) => entry.label)).toEqual(['工作機', '平板']);
    expect((await listCredentials(store.bucket, 'u_me'))[0]?.label).toBe('工作機');
  });

  // Two rows both saying "iPhone" is exactly the case renaming exists for, so
  // the Apple link has to be renameable on the same terms.
  test('the Apple link can be renamed too', async () => {
    const token = await signIn('u_me');
    await putAppleLink(store.bucket, 'apple-sub', 'u_me', NOW);

    const response = await rename('apple:apple-sub', token, { label: '我的 Apple' });

    expect(response.status).toBe(200);
    const entries = await listCredentials(store.bucket, 'u_me');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe('我的 Apple');
  });

  test('a blank name clears it rather than storing an empty one', async () => {
    const token = await signIn('u_me');
    await addPasskey('u_me', 'cred-one');

    const response = await rename('cred-one', token, { label: '   ' });

    expect(response.status).toBe(200);
    expect(((await response.json()) as ListBody).credentials[0]?.label).toBeNull();
    expect((await listCredentials(store.bucket, 'u_me'))[0]?.label).toBeNull();
  });

  test('surrounding whitespace is not part of the name', async () => {
    const token = await signIn('u_me');
    await addPasskey('u_me', 'cred-one');

    await rename('cred-one', token, { label: '  工作機  ' });

    expect((await listCredentials(store.bucket, 'u_me'))[0]?.label).toBe('工作機');
  });

  // The credential id is public to whoever holds it. Ownership is decided by
  // the session, never by the id in the path.
  test('someone else’s credential is not found, and is left alone', async () => {
    const token = await signIn('u_me');
    await addPasskey('u_me', 'mine');
    await createUser(store, NOW, 'u_them');
    await addPasskey('u_them', 'theirs', '別人的手機');

    expect((await rename('theirs', token, { label: '偷改' })).status).toBe(404);
    expect((await listCredentials(store.bucket, 'u_them'))[0]?.label).toBe('別人的手機');
  });

  test('an unauthenticated rename is refused', async () => {
    await createUser(store, NOW, 'u_me');
    await addPasskey('u_me', 'cred-one');

    const response = await app().request(
      '/v1/auth/credentials/cred-one',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: '工作機' }),
      },
      env()
    );

    expect(response.status).toBe(401);
    expect((await listCredentials(store.bucket, 'u_me'))[0]?.label).toBe('iPhone');
  });

  test('a name longer than the limit is rejected, not truncated', async () => {
    const token = await signIn('u_me');
    await addPasskey('u_me', 'cred-one');

    const response = await rename('cred-one', token, { label: '長'.repeat(61) });

    expect(response.status).toBe(400);
    expect((await listCredentials(store.bucket, 'u_me'))[0]?.label).toBe('iPhone');
  });
});
