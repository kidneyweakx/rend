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
  /**
   * Bumped by 「登出所有裝置」. Every token carries the value it was signed under,
   * so raising this one number invalidates all of them at once — the only
   * revocation a stateless bearer token allows.
   */
  tokenEpoch: number;
}

/**
 * Fill in fields that records written by an older build do not have.
 *
 * `tokenEpoch` did not always exist, and a `NaN`/`undefined` here would compare
 * unequal to every token's claim and silently sign that account out forever.
 */
function hydrate(raw: unknown): StoredUser {
  const stored = raw as StoredUser;
  return {
    ...stored,
    tokenEpoch: Number.isSafeInteger(stored.tokenEpoch) ? stored.tokenEpoch : 0,
  };
}

/**
 * `userId` is passed in when a credential ceremony already minted one — a
 * passkey stores the account's display name at creation time, so the id has to
 * exist before the authenticator is asked anything.
 */
export async function createUser(
  bucket: R2Bucket,
  now: number,
  userId?: string
): Promise<StoredUser> {
  const user: StoredUser = {
    id: userId ?? `u_${crypto.randomUUID()}`,
    createdAt: now,
    tokenEpoch: 0,
  };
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
  return hydrate(await object.json());
}

/**
 * 「登出所有裝置」 — invalidate every token ever issued for this account.
 *
 * Returns the new epoch so the caller can mint one fresh token: the device
 * asking to be the only one signed in should stay signed in, and making someone
 * re-run a passkey ceremony to achieve that would push them toward not doing it.
 *
 * Read-modify-write on a single object. Two of these racing would collapse into
 * one bump rather than two, which is harmless — both callers wanted every older
 * token dead, and both get that.
 */
export async function bumpTokenEpoch(bucket: R2Bucket, userId: string): Promise<number | null> {
  const user = await getUser(bucket, userId);
  if (!user) return null;

  const updated: StoredUser = { ...user, tokenEpoch: user.tokenEpoch + 1 };
  await bucket.put(userKey(userId), JSON.stringify(updated), {
    httpMetadata: { contentType: 'application/json' },
  });
  return updated.tokenEpoch;
}

/** Handles are derived, not stored — see `handleFor` in @repo/core. */
export function authorOf(userId: string) {
  return { id: userId, handle: handleFor(userId) };
}
