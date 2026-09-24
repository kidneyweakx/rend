// Push devices, in D1. Client-owned feed spec §15.3.
//
// A row is a token, its owner, a switch, a generation and wake bookkeeping —
// see `migrations/0009_push_devices.sql` for why there is nothing else, and
// why there must never be.

import { PUSH_DEVICES_PER_ACCOUNT_MAX } from '@repo/core';
import type { Store } from './store';

export interface PushRegistration {
  generation: string;
  wakeEnabled: boolean;
}

interface RegistrationRow {
  generation: string;
  wake_enabled: number;
}

const toRegistration = (row: RegistrationRow): PushRegistration => ({
  generation: row.generation,
  wakeEnabled: row.wake_enabled === 1,
});

/**
 * Register `token` to `userId`, or refresh an existing registration.
 *
 * One statement, so a token cannot end up with two owners:
 *
 * - same account again → idempotent. The generation and registration time are
 *   kept; only the switch, `updated_at` and any `disabled_at` change.
 * - another account's token → the row moves. The generation is replaced, so a
 *   wake still in flight for the old owner carries a generation the device no
 *   longer holds and is dropped there.
 *
 * Wake bookkeeping is kept either way: it describes the device, and resetting
 * it on an account switch would let one phone be woken twice in one window.
 *
 * Past `PUSH_DEVICES_PER_ACCOUNT_MAX` the stalest registrations are evicted in
 * the same batch.
 */
export async function registerPushDevice(
  store: Store,
  input: { token: string; userId: string; wakeEnabled: boolean; generation: string; now: number }
): Promise<PushRegistration> {
  const [upserted] = await store.db.batch<RegistrationRow>([
    store.db
      .prepare(
        `INSERT INTO push_devices (token, user_id, generation, wake_enabled, registered_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT (token) DO UPDATE SET
           generation = CASE WHEN push_devices.user_id = excluded.user_id
                             THEN push_devices.generation ELSE excluded.generation END,
           registered_at = CASE WHEN push_devices.user_id = excluded.user_id
                                THEN push_devices.registered_at ELSE excluded.registered_at END,
           user_id = excluded.user_id,
           wake_enabled = excluded.wake_enabled,
           disabled_at = NULL,
           updated_at = excluded.updated_at
         RETURNING generation, wake_enabled`
      )
      .bind(input.token, input.userId, input.generation, input.wakeEnabled ? 1 : 0, input.now),
    store.db
      .prepare(
        `DELETE FROM push_devices
         WHERE user_id = ?1 AND token NOT IN (
           SELECT token FROM push_devices WHERE user_id = ?1
           ORDER BY updated_at DESC, token LIMIT ?2
         )`
      )
      .bind(input.userId, PUSH_DEVICES_PER_ACCOUNT_MAX),
  ]);
  const row = upserted?.results[0];
  if (!row) throw new Error('push device upsert returned no row');
  return toRegistration(row);
}

/** The switch. `null` when this account holds no such token. */
export async function setPushWake(
  store: Store,
  input: { token: string; userId: string; enabled: boolean; now: number }
): Promise<PushRegistration | null> {
  const row = await store.db
    .prepare(
      `UPDATE push_devices SET wake_enabled = ?, updated_at = ?
       WHERE token = ? AND user_id = ?
       RETURNING generation, wake_enabled`
    )
    .bind(input.enabled ? 1 : 0, input.now, input.token, input.userId)
    .first<RegistrationRow>();
  return row ? toRegistration(row) : null;
}

/**
 * Logout and account switch. Only the caller's own row: a token that already
 * moved to another account is that account's now, and is not this session's
 * to remove.
 */
export async function unregisterPushDevice(
  store: Store,
  userId: string,
  token: string
): Promise<boolean> {
  const result = await store.db
    .prepare('DELETE FROM push_devices WHERE token = ? AND user_id = ?')
    .bind(token, userId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/** Account deletion. D1 has no scan page to truncate. */
export async function forgetPushDevices(store: Store, userId: string): Promise<number> {
  const result = await store.db
    .prepare('DELETE FROM push_devices WHERE user_id = ?')
    .bind(userId)
    .run();
  return result.meta.changes ?? 0;
}

export interface ClaimedWake {
  token: string;
  generation: string;
}

/**
 * Claim up to `limit` devices for the wake window `slot`, marking them woken
 * *before* anything is sent.
 *
 * Claim-then-send is what makes the daily ceiling hard rather than hopeful: a
 * device claimed for a slot is never claimed for it again, even if the send
 * that followed failed or timed out after Expo had already accepted it. A lost
 * window is the best-effort failure §15.3 already promises; a third wake is
 * the polling cost it forbids. Two overlapping cron runs cannot both claim a
 * row either — the `last_wake_slot < ?` guard is re-checked by the UPDATE.
 *
 * Eligibility is explicit account state only: wake switched on, token live,
 * and at least one 聯邦訂閱 — an account that follows nothing has no candidate
 * supply a wake could refresh.
 */
export async function claimWakes(
  store: Store,
  slot: string,
  now: number,
  limit: number
): Promise<ClaimedWake[]> {
  const { results } = await store.db
    .prepare(
      `UPDATE push_devices SET last_wake_slot = ?1, last_wake_at = ?2, receipt_id = NULL
       WHERE last_wake_slot < ?1 AND token IN (
         SELECT pd.token FROM push_devices pd
         WHERE pd.wake_enabled = 1 AND pd.disabled_at IS NULL AND pd.last_wake_slot < ?1
           AND EXISTS (SELECT 1 FROM source_subscriptions ss WHERE ss.user_id = pd.user_id)
         ORDER BY pd.last_wake_slot, pd.token
         LIMIT ?3
       )
       RETURNING token, generation`
    )
    .bind(slot, now, limit)
    .all<ClaimedWake>();
  return results;
}

/** How many eligible devices are still unclaimed for `slot` — the `deferred` in the log. */
export async function countUnclaimedWakes(store: Store, slot: string): Promise<number> {
  const row = await store.db
    .prepare(
      `SELECT COUNT(*) AS n FROM push_devices pd
       WHERE pd.wake_enabled = 1 AND pd.disabled_at IS NULL AND pd.last_wake_slot < ?
         AND EXISTS (SELECT 1 FROM source_subscriptions ss WHERE ss.user_id = pd.user_id)`
    )
    .bind(slot)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** What Expo said about one sent wake. */
export type WakeOutcome =
  | { token: string; kind: 'ticket'; receiptId: string }
  | { token: string; kind: 'unregistered' }
  | { token: string; kind: 'done' };

/** Record send-time outcomes: keep ticket ids for receipts, disable dead tokens. */
export async function recordWakeOutcomes(
  store: Store,
  outcomes: readonly WakeOutcome[],
  now: number
): Promise<void> {
  const statements = outcomes.flatMap((outcome) => {
    switch (outcome.kind) {
      case 'ticket':
        return [
          store.db
            .prepare('UPDATE push_devices SET receipt_id = ? WHERE token = ?')
            .bind(outcome.receiptId, outcome.token),
        ];
      case 'unregistered':
        return [disableStatement(store, outcome.token, now)];
      case 'done':
        return [];
    }
  });
  if (statements.length > 0) await store.db.batch(statements);
}

function disableStatement(store: Store, token: string, now: number): D1PreparedStatement {
  return store.db
    .prepare('UPDATE push_devices SET disabled_at = ?, receipt_id = NULL WHERE token = ?')
    .bind(now, token);
}

export interface PendingReceipt {
  token: string;
  receiptId: string;
}

/** Tickets old enough that Expo should have a receipt for them. */
export async function pendingReceipts(
  store: Store,
  sentBefore: number,
  limit: number
): Promise<PendingReceipt[]> {
  const { results } = await store.db
    .prepare(
      `SELECT token, receipt_id AS receiptId FROM push_devices
       WHERE receipt_id IS NOT NULL AND last_wake_at <= ?
       ORDER BY last_wake_at LIMIT ?`
    )
    .bind(sentBefore, limit)
    .all<PendingReceipt>();
  return results;
}

/**
 * Apply receipts. `unregistered` tokens are disabled; `resolved` ones just stop
 * being pending. A receipt id that matches no row any more (the token moved or
 * was re-woken since) changes nothing.
 */
export async function recordReceipts(
  store: Store,
  input: { resolved: readonly PendingReceipt[]; unregistered: readonly PendingReceipt[]; now: number }
): Promise<void> {
  const statements = [
    ...input.resolved.map(({ token, receiptId }) =>
      store.db
        .prepare('UPDATE push_devices SET receipt_id = NULL WHERE token = ? AND receipt_id = ?')
        .bind(token, receiptId)
    ),
    ...input.unregistered.map(({ token, receiptId }) =>
      store.db
        .prepare(
          'UPDATE push_devices SET disabled_at = ?, receipt_id = NULL WHERE token = ? AND receipt_id = ?'
        )
        .bind(input.now, token, receiptId)
    ),
  ];
  if (statements.length > 0) await store.db.batch(statements);
}

/** Expo keeps receipts for a day. Past that a pending id will never resolve. */
export async function expireReceipts(store: Store, sentBefore: number): Promise<void> {
  await store.db
    .prepare('UPDATE push_devices SET receipt_id = NULL WHERE receipt_id IS NOT NULL AND last_wake_at < ?')
    .bind(sentBefore)
    .run();
}
