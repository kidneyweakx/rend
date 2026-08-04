import { AUTH_CHALLENGE_TTL_MS } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import {
  deletePasskey,
  getPasskey,
  listCredentials,
  putAppleLink,
  putChallenge,
  putPasskey,
  takeChallenge,
  updatePasskeyCounter,
  type StoredPasskey,
} from '../src/storage/credentials';
import { createFakeStore } from './fake-d1';

const NOW = Date.parse('2026-08-03T00:00:00Z');

let store: ReturnType<typeof createFakeStore>;

beforeEach(() => {
  store = createFakeStore();
});

const passkey = (overrides: Partial<StoredPasskey> = {}): StoredPasskey => ({
  credentialId: 'cred-one',
  userId: 'u_1',
  publicKey: 'cHVibGlj',
  counter: 0,
  transports: ['internal'],
  label: 'iPhone',
  createdAt: NOW,
  ...overrides,
});

describe('challenges', () => {
  test('round-trip inside the TTL', async () => {
    await putChallenge(store.bucket, {
      challenge: 'abc123',
      purpose: 'login',
      userId: null,
      expiresAt: NOW + AUTH_CHALLENGE_TTL_MS,
    });

    const taken = await takeChallenge(store.bucket, 'abc123', NOW);
    expect(taken?.purpose).toBe('login');
  });

  test('are single use — a replay finds nothing', async () => {
    await putChallenge(store.bucket, {
      challenge: 'abc123',
      purpose: 'login',
      userId: null,
      expiresAt: NOW + AUTH_CHALLENGE_TTL_MS,
    });

    expect(await takeChallenge(store.bucket, 'abc123', NOW)).not.toBeNull();
    expect(await takeChallenge(store.bucket, 'abc123', NOW)).toBeNull();
  });

  test('an expired challenge is refused and still consumed', async () => {
    await putChallenge(store.bucket, {
      challenge: 'abc123',
      purpose: 'login',
      userId: null,
      expiresAt: NOW - 1,
    });

    expect(await takeChallenge(store.bucket, 'abc123', NOW)).toBeNull();
    // Consumed even though it was rejected: leaving it behind would let an
    // attacker keep probing the same key.
    expect(store.bucket.size()).toBe(0);
  });

  test('a challenge that is not base64url is rejected before touching storage', async () => {
    for (const bad of ['../../users/u_1', 'has/slash', 'has spaces', '']) {
      expect(await takeChallenge(store.bucket, bad, NOW)).toBeNull();
    }
  });
});

describe('passkeys', () => {
  test('store and read back', async () => {
    await putPasskey(store.bucket, passkey());
    expect((await getPasskey(store.bucket, 'cred-one'))?.userId).toBe('u_1');
  });

  test('a credential id with path characters cannot escape the prefix', async () => {
    expect(await getPasskey(store.bucket, '../../users/u_1.json')).toBeNull();
  });

  test('the counter only writes when it actually moved', async () => {
    const stored = passkey();
    await putPasskey(store.bucket, stored);

    await updatePasskeyCounter(store.bucket, stored, 0);
    expect((await getPasskey(store.bucket, 'cred-one'))?.counter).toBe(0);

    await updatePasskeyCounter(store.bucket, stored, 7);
    expect((await getPasskey(store.bucket, 'cred-one'))?.counter).toBe(7);
  });

  test('removing one clears both the credential and the user index entry', async () => {
    await putPasskey(store.bucket, passkey());
    expect(await listCredentials(store.bucket, 'u_1')).toHaveLength(1);

    await deletePasskey(store.bucket, 'u_1', 'cred-one');
    expect(await getPasskey(store.bucket, 'cred-one')).toBeNull();
    expect(await listCredentials(store.bucket, 'u_1')).toEqual([]);
  });
});

describe('listCredentials', () => {
  test('returns every method attached to the account, oldest first', async () => {
    await putPasskey(store.bucket, passkey({ credentialId: 'b', createdAt: NOW + 1000 }));
    await putPasskey(store.bucket, passkey({ credentialId: 'a', createdAt: NOW }));
    await putAppleLink(store.bucket, 'apple-sub', 'u_1', NOW + 2000);

    const entries = await listCredentials(store.bucket, 'u_1');
    expect(entries.map((entry) => entry.method)).toEqual(['passkey', 'passkey', 'apple']);
  });

  test('does not leak credentials belonging to another account', async () => {
    await putPasskey(store.bucket, passkey({ userId: 'u_1', credentialId: 'mine' }));
    await putPasskey(store.bucket, passkey({ userId: 'u_2', credentialId: 'theirs' }));

    const entries = await listCredentials(store.bucket, 'u_1');
    expect(entries.map((entry) => entry.id)).toEqual(['mine']);
  });

  test('an account with nothing attached lists nothing', async () => {
    expect(await listCredentials(store.bucket, 'u_nobody')).toEqual([]);
  });
});
