// Info subscriptions (§7.5) — which toppings are worth an inbox item.
//
// SQLite is the only store (§13.1). They used to have an MMKV twin as well,
// which meant two answers to "is the bell on for 咖啡" and a guest merge that
// moved one of them. One table, one answer.
//
// Three invariants live here rather than in the screens that toggle them:
//
// - only a topping that exists in that cup's **active** recipe can be
//   subscribed. A topping that is still only in a draft may never be applied,
//   and a subscription to it would be a bell on nothing;
// - toggling never touches the cup. It is not part of the recipe, it does not
//   change ranking, and it does not bump `revision` (§7.5, §15.2);
// - removing the topping or the cup takes the subscription with it (§7.5
//   cascade). `pruneInfoSubscriptions()` is that cascade, and it is run after
//   every cups save rather than at each place a topping can disappear.

import type { CupsState, InfoSubscription } from "@repo/core";
import type { AlgorithmDatabase } from "./types";

interface SubscriptionRow {
  cup_id: string;
  topping_id: string;
  os_alert_enabled: number;
  created_at: number;
}

export async function readInfoSubscriptions(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<InfoSubscription[]> {
  const rows = await db.getAllAsync<SubscriptionRow>(
    `SELECT cup_id, topping_id, os_alert_enabled, created_at
     FROM info_subscriptions WHERE profile_key = ?
     ORDER BY created_at ASC, cup_id ASC, topping_id ASC`,
    [profileKey],
  );
  return rows.map((row) => ({
    cupId: row.cup_id,
    toppingId: row.topping_id,
    osAlertEnabled: row.os_alert_enabled === 1,
    createdAt: row.created_at,
  }));
}

export type SetInfoSubscriptionResult =
  | { kind: "subscribed" }
  | { kind: "unsubscribed" }
  /** The topping is not in that cup's applied recipe (yet, or any more). */
  | { kind: "topping_not_found" };

/**
 * Turn the inbox bell for one topping on or off.
 *
 * A new subscription starts inbox-only (`osAlertEnabled` false). The OS alert
 * is a second, separate opt-in — `setInfoSubscriptionOsAlert` — because it is
 * the one that asks the OS for permission, and §15.3 says that request happens
 * only when someone explicitly turns on their first OS alert. Turning the bell
 * off deletes the row, and the OS alert goes with it.
 */
export async function setInfoSubscription(
  db: AlgorithmDatabase,
  profileKey: string,
  cups: CupsState,
  input: { cupId: string; toppingId: string; enabled: boolean; now: number },
): Promise<SetInfoSubscriptionResult> {
  if (!input.enabled) {
    await db.runAsync(
      `DELETE FROM info_subscriptions
       WHERE profile_key = ? AND cup_id = ? AND topping_id = ?`,
      [profileKey, input.cupId, input.toppingId],
    );
    return { kind: "unsubscribed" };
  }

  const cup = cups.cups.find((candidate) => candidate.id === input.cupId);
  if (!cup?.toppings.some((topping) => topping.id === input.toppingId)) {
    return { kind: "topping_not_found" };
  }

  // DO NOTHING keeps the first `created_at`. The inbox only considers posts
  // that arrived after it (「新」), so re-toggling must not quietly reset that.
  await db.runAsync(
    `INSERT INTO info_subscriptions
       (profile_key, cup_id, topping_id, os_alert_enabled, created_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT (profile_key, cup_id, topping_id) DO NOTHING`,
    [profileKey, input.cupId, input.toppingId, input.now],
  );
  return { kind: "subscribed" };
}

export type SetOsAlertResult =
  | { kind: "updated"; enabled: boolean }
  /** No bell on that topping: an OS alert rides on an inbox subscription. */
  | { kind: "not_subscribed" };

/**
 * Record whether this topping's new inbox items may also become OS alerts.
 *
 * §7.5: 「`osAlertEnabled` 只代表使用者意圖，實際權限仍以 OS permission state
 * 為準」. So this writes intent only — it is true even while the OS permission
 * is denied, and `libs/push/wake.ts` checks the permission at the moment an
 * alert would be shown. Like the bell itself, it never touches the cup or its
 * revision.
 */
export async function setInfoSubscriptionOsAlert(
  db: AlgorithmDatabase,
  profileKey: string,
  input: { cupId: string; toppingId: string; enabled: boolean },
): Promise<SetOsAlertResult> {
  const result = await db.runAsync(
    `UPDATE info_subscriptions SET os_alert_enabled = ?
     WHERE profile_key = ? AND cup_id = ? AND topping_id = ?`,
    [input.enabled ? 1 : 0, profileKey, input.cupId, input.toppingId],
  );
  return result.changes > 0
    ? { kind: "updated", enabled: input.enabled }
    : { kind: "not_subscribed" };
}

/** Does anything in this profile want OS alerts? Decides the server's wake switch. */
export async function hasOsAlertSubscription(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<boolean> {
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM info_subscriptions
     WHERE profile_key = ? AND os_alert_enabled = 1`,
    [profileKey],
  );
  return (row?.count ?? 0) > 0;
}

/**
 * The §7.5 cascade: drop subscriptions whose cup or topping no longer exists.
 *
 * Takes the whole `CupsState` and removes whatever it does not contain, rather
 * than being told which topping went away — a topping can leave through an
 * applied draft, 「少一點」, a deleted cup or a reset, and a cascade that has to
 * be called from each of those is one that eventually is not.
 */
export async function pruneInfoSubscriptions(
  db: AlgorithmDatabase,
  profileKey: string,
  cups: CupsState,
): Promise<number> {
  const live = new Set(
    cups.cups.flatMap((cup) =>
      cup.toppings.map((topping) => `${cup.id}\u0000${topping.id}`),
    ),
  );
  const existing = await readInfoSubscriptions(db, profileKey);
  let removed = 0;
  for (const subscription of existing) {
    if (live.has(`${subscription.cupId}\u0000${subscription.toppingId}`)) {
      continue;
    }
    const result = await db.runAsync(
      `DELETE FROM info_subscriptions
       WHERE profile_key = ? AND cup_id = ? AND topping_id = ?`,
      [profileKey, subscription.cupId, subscription.toppingId],
    );
    removed += result.changes;
  }
  return removed;
}

/**
 * §6.1.1: move a guest's subscriptions to the account it just signed into.
 *
 * Runs after `executeGuestMerge()` has moved the cups — same cup and topping
 * ids, so the rows stay valid as they are. Refuses when the target already has
 * subscriptions, for the same reason the cups move refuses a non-empty target:
 * a merge is never a blend of two people's declarations.
 *
 * Moved, not copied: the guest rows are gone afterwards, so there is nothing
 * left to merge a second time.
 */
export async function moveInfoSubscriptions(
  db: AlgorithmDatabase,
  sourceProfileKey: string,
  targetProfileKey: string,
): Promise<{ kind: "moved"; count: number } | { kind: "target_not_empty" }> {
  let outcome:
    | { kind: "moved"; count: number }
    | { kind: "target_not_empty" } = { kind: "moved", count: 0 };
  await db.withTransactionAsync(async () => {
    const occupied = await db.getFirstAsync<{ count: number }>(
      "SELECT COUNT(*) AS count FROM info_subscriptions WHERE profile_key = ?",
      [targetProfileKey],
    );
    if ((occupied?.count ?? 0) > 0) {
      outcome = { kind: "target_not_empty" };
      return;
    }
    const result = await db.runAsync(
      "UPDATE info_subscriptions SET profile_key = ? WHERE profile_key = ?",
      [targetProfileKey, sourceProfileKey],
    );
    outcome = { kind: "moved", count: result.changes };
  });
  return outcome;
}
