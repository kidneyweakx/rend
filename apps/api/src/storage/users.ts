import { handleFor } from '@repo/core';
import { preferredUsername } from '../fediverse/config';
import { userKey } from './keys';

/**
 * Reverse lookup for the ActivityPub username.
 *
 * `preferredUsername()` derives an ASCII wire name from a user id one-way, so
 * serving `/ap/users/u8d9b9551` needs this mapping to get back to the account.
 */
function usernameKey(username: string): string {
  return `fediverse/usernames/${username}.json`;
}

export async function userIdForUsername(
  bucket: R2Bucket,
  username: string
): Promise<string | null> {
  const object = await bucket.get(usernameKey(username));
  if (!object) return null;
  const parsed = (await object.json()) as { userId?: string };
  return typeof parsed.userId === 'string' ? parsed.userId : null;
}

/**
 * An account is a device and a soft nickname. No email, no display name, no
 * bio, no follower count — there is nothing here to build a status game on.
 */
export interface StoredUser {
  id: string;
  createdAt: number;
}

export async function createUser(bucket: R2Bucket, now: number): Promise<StoredUser> {
  const user: StoredUser = { id: `u_${crypto.randomUUID()}`, createdAt: now };
  await Promise.all([
    bucket.put(userKey(user.id), JSON.stringify(user), {
      httpMetadata: { contentType: 'application/json' },
    }),
    bucket.put(
      usernameKey(preferredUsername(user.id)),
      JSON.stringify({ userId: user.id, username: preferredUsername(user.id) }),
      { httpMetadata: { contentType: 'application/json' } }
    ),
  ]);
  return user;
}

export async function getUser(bucket: R2Bucket, userId: string): Promise<StoredUser | null> {
  const object = await bucket.get(userKey(userId));
  if (!object) return null;
  return (await object.json()) as StoredUser;
}

/** Handles are derived, not stored — see `handleFor` in @repo/core. */
export function authorOf(userId: string) {
  return { id: userId, handle: handleFor(userId) };
}
