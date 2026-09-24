// 訂閱（幫忙付水費）rows, in D1. spec.md §3.5.
//
// Not 聯邦訂閱 — that is `sources.ts`. Written by exactly two things: the
// RevenueCat webhook and `POST /v1/subscription/refresh`. Read on every
// authenticated request through `getSessionAccount()`'s LEFT JOIN, never
// through a lookup of its own.

import type { StoredSubscriptionStatus, SubscriptionEnvironment } from '@repo/core';
import type { Store } from './store';

export interface StoredSubscription {
  userId: string;
  status: StoredSubscriptionStatus;
  entitlement: string;
  productId: string;
  store: string;
  originalTxnId: string;
  expiresAt: number;
  environment: SubscriptionEnvironment;
  /** When the store said this — the event's timestamp, not when it arrived. */
  updatedAt: number;
}

interface SubscriptionRow {
  user_id: string;
  status: StoredSubscriptionStatus;
  entitlement: string;
  product_id: string;
  store: string;
  original_txn_id: string;
  expires_at: number;
  environment: SubscriptionEnvironment;
  updated_at: number;
}

function toSubscription(row: SubscriptionRow): StoredSubscription {
  return {
    userId: row.user_id,
    status: row.status,
    entitlement: row.entitlement,
    productId: row.product_id,
    store: row.store,
    originalTxnId: row.original_txn_id,
    expiresAt: row.expires_at,
    environment: row.environment,
    updatedAt: row.updated_at,
  };
}

const COLUMNS =
  'user_id, status, entitlement, product_id, store, original_txn_id, expires_at, environment, updated_at';

/**
 * Upsert keyed on the account. The `WHERE` on the update is the out-of-order
 * guard: webhooks retry and arrive late, and a RENEWAL from last week must not
 * overwrite this week's EXPIRATION.
 */
function upsertStatement(store: Store, row: StoredSubscription): D1PreparedStatement {
  return store.db
    .prepare(
      `INSERT INTO subscriptions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)` +
        ' ON CONFLICT (user_id) DO UPDATE SET' +
        ' status = excluded.status, entitlement = excluded.entitlement,' +
        ' product_id = excluded.product_id, store = excluded.store,' +
        ' original_txn_id = excluded.original_txn_id, expires_at = excluded.expires_at,' +
        ' environment = excluded.environment, updated_at = excluded.updated_at' +
        ' WHERE excluded.updated_at >= subscriptions.updated_at'
    )
    .bind(
      row.userId,
      row.status,
      row.entitlement,
      row.productId,
      row.store,
      row.originalTxnId,
      row.expiresAt,
      row.environment,
      row.updatedAt
    );
}

export async function getSubscription(
  store: Store,
  userId: string
): Promise<StoredSubscription | null> {
  const row = await store.db
    .prepare(`SELECT ${COLUMNS} FROM subscriptions WHERE user_id = ?`)
    .bind(userId)
    .first<SubscriptionRow>();
  return row ? toSubscription(row) : null;
}

/** Is `userId` an xrend account? Webhook ids are RevenueCat's claim, not ours. */
export async function accountExists(store: Store, userId: string): Promise<boolean> {
  const row = await store.db
    .prepare('SELECT 1 AS hit FROM users WHERE id = ?')
    .bind(userId)
    .first<{ hit: number }>();
  return row !== null;
}

/**
 * Record what a webhook event said.
 *
 * Throws on a UNIQUE violation of `original_txn_id` — the same store
 * subscription already feeding another account without a TRANSFER having
 * moved it. That is not something to resolve here by guessing who owns it.
 */
export async function putSubscription(store: Store, row: StoredSubscription): Promise<void> {
  await upsertStatement(store, row).run();
}

/**
 * Record what RevenueCat's REST API says this account has, which is the
 * authority on ownership: if it reports this transaction for `row.userId`,
 * RevenueCat has already moved it here, and any other account still holding
 * the row is the stale side of a TRANSFER whose webhook we never got.
 *
 * One batch, so the old owner losing it and the new owner gaining it are the
 * same transaction.
 */
export async function reconcileSubscription(store: Store, row: StoredSubscription): Promise<void> {
  await store.db.batch([
    store.db
      .prepare('DELETE FROM subscriptions WHERE original_txn_id = ? AND user_id <> ?')
      .bind(row.originalTxnId, row.userId),
    upsertStatement(store, row),
  ]);
}

/**
 * RevenueCat has no entitlement for this account at all. Whatever we held is
 * over — kept as `expired` rather than deleted, so the row still says which
 * store it came from.
 */
export async function expireSubscription(store: Store, userId: string, now: number): Promise<void> {
  await store.db
    .prepare(
      "UPDATE subscriptions SET status = 'expired', updated_at = ?" +
        " WHERE user_id = ? AND status IN ('active', 'grace')"
    )
    .bind(now, userId)
    .run();
}

/**
 * `TRANSFER` — the receipt moved from one app_user_id to another, which is what
 * happens when someone restores their Apple purchase on a new xrend account.
 *
 * The old accounts' rows are deleted *first*. `original_txn_id` is UNIQUE, so
 * inserting the new owner's row while the old one still exists would violate
 * it — the new account would never get what it paid for, and the abandoned one
 * would keep it.
 *
 * The old accounts lose it whether or not the new one is an xrend account we
 * know: RevenueCat has already said they no longer own it. Returns whether a
 * row was actually moved to `toUserId`; `false` means there was nothing here to
 * move, and the caller should ask RevenueCat what the new owner has.
 */
export async function transferSubscription(
  store: Store,
  fromUserIds: readonly string[],
  toUserId: string | null,
  now: number
): Promise<boolean> {
  if (fromUserIds.length === 0) return false;
  const placeholders = fromUserIds.map(() => '?').join(', ');

  const previous = await store.db
    .prepare(
      `SELECT ${COLUMNS} FROM subscriptions WHERE user_id IN (${placeholders})` +
        ' ORDER BY expires_at DESC LIMIT 1'
    )
    .bind(...fromUserIds)
    .first<SubscriptionRow>();

  const statements = [
    store.db
      .prepare(`DELETE FROM subscriptions WHERE user_id IN (${placeholders})`)
      .bind(...fromUserIds),
  ];
  if (previous && toUserId) {
    statements.push(
      upsertStatement(store, { ...toSubscription(previous), userId: toUserId, updatedAt: now })
    );
  }
  await store.db.batch(statements);
  return Boolean(previous && toUserId);
}
