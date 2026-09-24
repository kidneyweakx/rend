// Accounts, in D1.
//
// Nothing about an account is a blob, and three of the four questions asked of
// this table are lookups by something other than the primary key — the actor
// name, and "does anyone have 暴力模式 on". Those were an R2 mirror object and a
// zero-byte flag registry respectively; here they are a unique index and a
// partial index, with nothing to keep in sync.

import {
  handleFor,
  isStoredSubscriptionStatus,
  isSubscriptionEnvironment,
  type SubscriptionRecord,
} from '@repo/core';
import { preferredUsername } from '../fediverse/config';
import type { Store } from './store';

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
  violentMode: boolean;
}

interface UserRow {
  id: string;
  created_at: number;
  token_epoch: number;
  violent_mode: number;
}

/**
 * A row is not a `StoredUser` — SQLite has no boolean, and `token_epoch` has to
 * survive a NULL from a row written before the column existed rather than
 * becoming `NaN`, which would compare unequal to every token's claim and sign
 * that account out forever.
 */
function toUser(row: UserRow): StoredUser {
  return {
    id: row.id,
    createdAt: row.created_at,
    tokenEpoch: Number.isSafeInteger(row.token_epoch) ? row.token_epoch : 0,
    violentMode: row.violent_mode === 1,
  };
}

/**
 * `userId` is passed in when a credential ceremony already minted one — a
 * passkey stores the account's display name at creation time, so the id has to
 * exist before the authenticator is asked anything.
 */
export async function createUser(
  store: Store,
  now: number,
  userId?: string
): Promise<StoredUser> {
  const id = userId ?? `u_${crypto.randomUUID()}`;
  await store.db
    .prepare(
      'INSERT INTO users (id, username, created_at, token_epoch, violent_mode) VALUES (?, ?, ?, 0, 0)'
    )
    .bind(id, preferredUsername(id), now)
    .run();

  return { id, createdAt: now, tokenEpoch: 0, violentMode: false };
}

export async function getUser(store: Store, userId: string): Promise<StoredUser | null> {
  const row = await store.db
    .prepare('SELECT id, created_at, token_epoch, violent_mode FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  return row ? toUser(row) : null;
}

/** The account, plus the subscription `requireSession` needs to know about. */
export interface SessionAccount extends StoredUser {
  subscription: SubscriptionRecord | null;
}

interface SessionAccountRow extends UserRow {
  sub_status: string | null;
  sub_expires_at: number | null;
  sub_environment: string | null;
}

/**
 * A row that does not parse is no subscription, not an error: this runs on
 * every authenticated request, and a malformed billing row must cost its owner
 * the paid feature rather than every other feature too.
 */
function toSubscription(row: SessionAccountRow): SubscriptionRecord | null {
  if (!isStoredSubscriptionStatus(row.sub_status)) return null;
  if (!isSubscriptionEnvironment(row.sub_environment)) return null;
  if (typeof row.sub_expires_at !== 'number') return null;
  return { status: row.sub_status, expiresAt: row.sub_expires_at, environment: row.sub_environment };
}

/**
 * What `requireSession` reads on every request: `getUser` plus the account's
 * subscription, in one query.
 *
 * A LEFT JOIN rather than a second lookup because the account read is already
 * paid for — it is how the token epoch gets checked — and the subscription
 * check is needed on exactly the requests that do that read. Spec §3.7: do not
 * add a round trip for this.
 */
export async function getSessionAccount(
  store: Store,
  userId: string
): Promise<SessionAccount | null> {
  const row = await store.db
    .prepare(
      'SELECT u.id, u.created_at, u.token_epoch, u.violent_mode,' +
        ' s.status AS sub_status, s.expires_at AS sub_expires_at, s.environment AS sub_environment' +
        ' FROM users u LEFT JOIN subscriptions s ON s.user_id = u.id WHERE u.id = ?'
    )
    .bind(userId)
    .first<SessionAccountRow>();
  return row ? { ...toUser(row), subscription: toSubscription(row) } : null;
}

/**
 * Reverse lookup for the ActivityPub username.
 *
 * `preferredUsername()` derives an ASCII wire name from a user id one-way, so
 * serving `/ap/users/u8d9b9551` needs this mapping to get back to the account.
 */
export async function userIdForUsername(
  store: Store,
  username: string
): Promise<string | null> {
  const row = await store.db
    .prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/**
 * 「登出所有裝置」 — invalidate every token ever issued for this account.
 *
 * Returns the new epoch so the caller can mint one fresh token: the device
 * asking to be the only one signed in should stay signed in, and making someone
 * re-run a passkey ceremony to achieve that would push them toward not doing it.
 *
 * `token_epoch = token_epoch + 1` is evaluated by SQLite, so unlike the R2
 * version this is not a read-modify-write and two of these racing produce two
 * bumps rather than one. `RETURNING` means it also costs one round trip.
 */
export async function bumpTokenEpoch(store: Store, userId: string): Promise<number | null> {
  const row = await store.db
    .prepare('UPDATE users SET token_epoch = token_epoch + 1 WHERE id = ? RETURNING token_epoch')
    .bind(userId)
    .first<{ token_epoch: number }>();
  return row?.token_epoch ?? null;
}

/** 暴力模式 の on/off. Returns null when there is no such account. */
export async function setViolentMode(
  store: Store,
  userId: string,
  enabled: boolean
): Promise<StoredUser | null> {
  const row = await store.db
    .prepare(
      'UPDATE users SET violent_mode = ? WHERE id = ?' +
        ' RETURNING id, created_at, token_epoch, violent_mode'
    )
    .bind(enabled ? 1 : 0, userId)
    .first<UserRow>();
  return row ? toUser(row) : null;
}

/**
 * Is anyone asking for uncooled imports?
 *
 * The ingest calls this once per round. False means the cooler's refusal stands
 * for everything that comes in, which is the default and stays the default —
 * the archive does not accumulate raw content just in case.
 *
 * `posts_raw`'s sibling: a partial index over the handful of rows with the flag
 * on, so this never looks at an account that does not have it.
 */
export async function anyViolentMode(store: Store): Promise<boolean> {
  const row = await store.db
    .prepare('SELECT 1 AS hit FROM users WHERE violent_mode = 1 LIMIT 1')
    .first<{ hit: number }>();
  return row !== null;
}

export async function deleteUser(store: Store, userId: string): Promise<void> {
  await store.db.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
}

/** Handles are derived, not stored — see `handleFor` in @repo/core. */
export function authorOf(userId: string) {
  return { id: userId, handle: handleFor(userId) };
}
