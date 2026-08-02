import { handleFor } from '@repo/core';
import { userKey } from './keys';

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
  await bucket.put(userKey(user.id), JSON.stringify(user), {
    httpMetadata: { contentType: 'application/json' },
  });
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
