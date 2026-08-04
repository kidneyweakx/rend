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
  /**
   * 暴力模式 — serve this account the uncooled imports.
   *
   * On the account record rather than in a client preference because it decides
   * what the *server* returns, and `requireSession` already reads this record on
   * every request for `tokenEpoch`, so reading it costs nothing extra.
   */
  violentMode?: boolean;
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
    // Defaults off, so a record written before the mode existed reads as an
    // account that has not asked for uncooled content — which it has not.
    violentMode: stored.violentMode === true,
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

/**
 * 暴力模式 の on/off, plus the registry entry the ingest reads.
 *
 * The zero-byte `flags/violent/<userId>` object exists so the cron can answer
 * "does anyone want uncooled imports?" with one `list({ limit: 1 })` instead of
 * scanning every account record. Kept in step with the flag here, in the one
 * function that sets it, rather than by each caller remembering — same reason
 * `putPost` writes the author index.
 */
export async function setViolentMode(
  bucket: R2Bucket,
  userId: string,
  enabled: boolean
): Promise<StoredUser | null> {
  const user = await getUser(bucket, userId);
  if (!user) return null;

  const updated: StoredUser = { ...user, violentMode: enabled };
  await bucket.put(userKey(userId), JSON.stringify(updated), {
    httpMetadata: { contentType: 'application/json' },
  });

  await (enabled
    ? bucket.put(violentFlagKey(userId), '')
    : bucket.delete(violentFlagKey(userId)));

  return updated;
}

export function violentFlagKey(userId: string): string {
  return `flags/violent/${userId}`;
}

/**
 * Is anyone asking for uncooled imports?
 *
 * The ingest calls this once per round. False means the cooler's refusal stands
 * for everything that comes in, which is the default and stays the default —
 * the archive does not accumulate raw content just in case.
 */
export async function anyViolentMode(bucket: R2Bucket): Promise<boolean> {
  const listed = await bucket.list({ prefix: 'flags/violent/', limit: 1 });
  return listed.objects.length > 0;
}

/** Handles are derived, not stored — see `handleFor` in @repo/core. */
export function authorOf(userId: string) {
  return { id: userId, handle: handleFor(userId) };
}
