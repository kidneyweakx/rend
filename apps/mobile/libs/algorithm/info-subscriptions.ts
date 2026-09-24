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
 * `osAlertEnabled` is always written false: it records intent for the OS alert
 * phase (§15.3), which this build does not have, so there is no switch that
 * could honestly set it.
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
