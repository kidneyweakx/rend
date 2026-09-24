// The free AI-softening quota, in D1. spec.md §3.2.
//
// One row per account per Taipei month, created by the first rewrite that is
// actually adopted. There is no reset job — `period` is the key, so next month
// is a row that does not exist yet.

import type { Store } from './store';

/** Adopted AI rewrites this account has had in `period`. No row is zero. */
export async function readQuotaUsed(store: Store, userId: string, period: string): Promise<number> {
  const row = await store.db
    .prepare('SELECT used FROM ai_quota WHERE user_id = ? AND period = ?')
    .bind(userId, period)
    .first<{ used: number }>();
  return row?.used ?? 0;
}

/**
 * Spend one, if one is left. Returns the new count, or `null` when the quota
 * was already at `limit`.
 *
 * One statement, and the limit is checked by SQLite inside it rather than by a
 * read beforehand — two requests racing for the last free soften get one
 * success and one `null`, not two successes. The caller treats `null` as
 * "fall back to the rules result", so the loser is never shown a rewrite it
 * was not counted for.
 */
export async function consumeQuota(
  store: Store,
  userId: string,
  period: string,
  limit: number
): Promise<number | null> {
  if (limit < 1) return null;
  const row = await store.db
    .prepare(
      'INSERT INTO ai_quota (user_id, period, used) VALUES (?, ?, 1)' +
        ' ON CONFLICT (user_id, period) DO UPDATE SET used = ai_quota.used + 1' +
        ' WHERE ai_quota.used < ?' +
        ' RETURNING used'
    )
    .bind(userId, period, limit)
    .first<{ used: number }>();
  return row?.used ?? null;
}
