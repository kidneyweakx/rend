import { describe, expect, test } from 'bun:test';
import { issueToken, verifyToken } from '../src/session';

const SECRET = 'test-secret-do-not-ship';

describe('session tokens', () => {
  test('a freshly issued token verifies back to its user and epoch', async () => {
    const token = await issueToken(SECRET, 'u_123', 0);
    expect(await verifyToken(SECRET, token)).toEqual({ userId: 'u_123', tokenEpoch: 0 });
  });

  test('the epoch survives the round trip', async () => {
    const token = await issueToken(SECRET, 'u_123', 7);
    expect(await verifyToken(SECRET, token)).toEqual({ userId: 'u_123', tokenEpoch: 7 });
  });

  test('a token signed with another secret does not verify', async () => {
    const token = await issueToken('some-other-secret', 'u_123', 0);
    expect(await verifyToken(SECRET, token)).toBeNull();
  });

  test('you cannot swap the user id and keep the signature', async () => {
    const token = await issueToken(SECRET, 'u_123', 0);
    const signature = token.slice(token.lastIndexOf('.'));
    expect(await verifyToken(SECRET, `u_victim.0${signature}`)).toBeNull();
  });

  // The whole point of putting the epoch inside what the HMAC covers: it cannot
  // be edited back to survive a 「登出所有裝置」.
  test('you cannot roll the epoch back and keep the signature', async () => {
    const token = await issueToken(SECRET, 'u_123', 5);
    const signature = token.slice(token.lastIndexOf('.'));
    expect(await verifyToken(SECRET, `u_123.4${signature}`)).toBeNull();
    expect(await verifyToken(SECRET, `u_123.0${signature}`)).toBeNull();
  });

  test('a user id containing dots still round-trips', async () => {
    // Not minted for federated authors today, but the payload is split from the
    // right precisely so an id with a dot cannot be read as somebody else's.
    const token = await issueToken(SECRET, 'remote:@a.b@host.social', 2);
    expect(await verifyToken(SECRET, token)).toEqual({
      userId: 'remote:@a.b@host.social',
      tokenEpoch: 2,
    });
  });

  test('malformed tokens are rejected, not thrown on', async () => {
    for (const bad of [
      '',
      '.',
      '..',
      'nodot',
      'u_1.',
      'u_1.0',
      'u_1.0.',
      'u_1.!!!not-base64!!!',
      'u_1.0.!!!not-base64!!!',
    ]) {
      expect(await verifyToken(SECRET, bad)).toBeNull();
    }
  });

  // `Number.parseInt('0abc')` is 0, which would verify against a signature
  // covering a different payload if the epoch were parsed loosely.
  test('an epoch that is not exactly digits is rejected', async () => {
    const token = await issueToken(SECRET, 'u_123', 0);
    const signature = token.slice(token.lastIndexOf('.'));
    for (const bad of ['0abc', '00x', '-1', '1e3', ' 0', '+0']) {
      expect(await verifyToken(SECRET, `u_123.${bad}${signature}`)).toBeNull();
    }
  });
});
