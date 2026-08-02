import { describe, expect, test } from 'bun:test';
import { issueToken, verifyToken } from '../src/session';

const SECRET = 'test-secret-do-not-ship';

describe('session tokens', () => {
  test('a freshly issued token verifies back to its user', async () => {
    const token = await issueToken(SECRET, 'u_123');
    expect(await verifyToken(SECRET, token)).toBe('u_123');
  });

  test('a token signed with another secret does not verify', async () => {
    const token = await issueToken('some-other-secret', 'u_123');
    expect(await verifyToken(SECRET, token)).toBeNull();
  });

  test('you cannot swap the user id and keep the signature', async () => {
    const token = await issueToken(SECRET, 'u_123');
    const signature = token.slice(token.lastIndexOf('.'));
    expect(await verifyToken(SECRET, `u_victim${signature}`)).toBeNull();
  });

  test('malformed tokens are rejected, not thrown on', async () => {
    for (const bad of ['', '.', 'nodot', 'u_1.', 'u_1.!!!not-base64!!!']) {
      expect(await verifyToken(SECRET, bad)).toBeNull();
    }
  });
});
