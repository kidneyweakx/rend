// The inbox's native edge: MMKV for the recipe, SQLite for the rows, and a tiny
// external store for the unread badge.
//
// Kept apart from `generate.ts` for the usual reason — that file runs under
// `bun test`, and this one imports `expo-sqlite` and MMKV.
//
// The badge is not persisted anywhere of its own. It is `COUNT(*)` over
// `inbox_items`, read after anything that can change it; a mirrored counter in
// MMKV would be the cache-of-a-cache §13.1 rules out, and would drift. The cost
// is that the number arrives a few milliseconds after the bell on a cold start
// — an empty bell for one frame, never a wrong number.

import { feedModeAt, type CupsState } from "@repo/core";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  localProfileKey,
  openAlgorithmDatabase,
} from "../algorithm";
import { countUnreadInbox } from "../algorithm/inbox";
import {
  pruneInfoSubscriptions,
  readInfoSubscriptions,
  setInfoSubscription,
  setInfoSubscriptionOsAlert,
} from "../algorithm/info-subscriptions";
import { readAvoidRulesSync, readCupsSync } from "../cups/store";
import { prefs } from "../storage";
import type { NewInboxItem } from "../algorithm/inbox";
import { backfillInboxItems } from "./generate";

let unread: { profileKey: string; count: number } | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Re-read the unread count for whoever is signed in now. */
export async function refreshInboxUnread(): Promise<void> {
  const profileKey = localProfileKey(prefs);
  try {
    const db = await openAlgorithmDatabase();
    const count = await countUnreadInbox(db, profileKey);
    if (localProfileKey(prefs) !== profileKey) return;
    if (unread?.profileKey === profileKey && unread.count === count) return;
    unread = { profileKey, count };
    emit();
  } catch {
    // Leave the last known count. A badge that disappears because a read
    // failed would claim there is nothing unread, which we do not know.
  }
}

/** `null` until the first read for this profile has landed. */
export function useInboxUnread(): number | null {
  const profileKey = localProfileKey(prefs);
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => unread,
  );
  return snapshot?.profileKey === profileKey ? snapshot.count : null;
}

let inFlight: Promise<NewInboxItem[]> | null = null;

/**
 * §15.2's backfill for the current profile. Single-flight: refresh, pagination
 * and a background wake can all finish a sync, and two concurrent passes would
 * each see the other's post as not-yet-inboxed.
 *
 * Resolves to the items this pass created. The feed ignores them; a wake turns
 * at most one into an OS alert (`libs/push/wake.ts`).
 */
export function runInboxBackfill(): Promise<NewInboxItem[]> {
  inFlight ??= (async () => {
    const profileKey = localProfileKey(prefs);
    try {
      const db = await openAlgorithmDatabase();
      const inserted = await backfillInboxItems(db, profileKey, {
        avoids: readAvoidRulesSync(prefs, profileKey),
        cups: readCupsSync(prefs, profileKey),
        mode: feedModeAt(new Date()),
        now: Date.now(),
      });
      await refreshInboxUnread();
      return inserted;
    } catch {
      // The inbox is best-effort bookkeeping on top of a sync that already
      // succeeded; the next sync tries again from the same reservoir.
      return [];
    }
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** 「重置我的演算法」 and account switches: forget the last count outright. */
export function resetInboxUnread(): void {
  unread = null;
  emit();
}

/**
 * The §7.5 cascade, run after every cups save. Fire-and-forget: the recipe
 * write has already happened and must not wait on SQLite.
 */
export function pruneInfoSubscriptionsFor(
  profileKey: string,
  state: CupsState,
): void {
  void openAlgorithmDatabase()
    .then((db) => pruneInfoSubscriptions(db, profileKey, state))
    .then((removed) => {
      if (removed > 0) emitSubscriptionsChanged(profileKey);
    })
    .catch(() => undefined);
}

const subscriptionListeners = new Set<(profileKey: string) => void>();

/**
 * Told whenever a profile's info subscriptions may have changed — a bell, an
 * OS alert switch, the §7.5 cascade. The push layer listens so the server's
 * wake switch follows "does anything here still want an OS alert" without this
 * module having to know push exists.
 */
export function onInfoSubscriptionsChanged(
  listener: (profileKey: string) => void,
): () => void {
  subscriptionListeners.add(listener);
  return () => subscriptionListeners.delete(listener);
}

function emitSubscriptionsChanged(profileKey: string): void {
  for (const listener of subscriptionListeners) listener(profileKey);
}

export type InfoSubscriptionsState =
  | { kind: "loading" }
  | {
      kind: "ready";
      keys: ReadonlySet<string>;
      /** The subset whose new items may also become OS alerts (§7.5 intent). */
      osAlertKeys: ReadonlySet<string>;
    }
  | { kind: "error" };

export function infoSubscriptionKey(cupId: string, toppingId: string): string {
  return `${cupId}\u0000${toppingId}`;
}

/**
 * Which toppings have their bell on, for the editor's topping sheet.
 *
 * Loading is a real state: the switch is disabled until SQLite answers rather
 * than drawn "off" and then flipping, which would read as the app changing its
 * mind about what you asked for.
 */
export function useInfoSubscriptions(profileKey: string) {
  const [state, setState] = useState<InfoSubscriptionsState>({ kind: "loading" });

  const reload = useCallback(async () => {
    try {
      const db = await openAlgorithmDatabase();
      const rows = await readInfoSubscriptions(db, profileKey);
      setState({
        kind: "ready",
        keys: new Set(rows.map((row) => infoSubscriptionKey(row.cupId, row.toppingId))),
        osAlertKeys: new Set(
          rows
            .filter((row) => row.osAlertEnabled)
            .map((row) => infoSubscriptionKey(row.cupId, row.toppingId)),
        ),
      });
    } catch {
      setState({ kind: "error" });
    }
  }, [profileKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const toggle = useCallback(
    async (cups: CupsState, cupId: string, toppingId: string, enabled: boolean) => {
      const db = await openAlgorithmDatabase();
      const result = await setInfoSubscription(db, profileKey, cups, {
        cupId,
        enabled,
        now: Date.now(),
        toppingId,
      });
      // No backfill here: only posts that arrive *after* the bell was turned on
      // count as 「新」, so the next sync is the earliest anything can match.
      await reload();
      emitSubscriptionsChanged(profileKey);
      return result;
    },
    [profileKey, reload],
  );

  /** The OS-alert intent for one subscribed topping. Permission is the caller's job. */
  const setOsAlert = useCallback(
    async (cupId: string, toppingId: string, enabled: boolean) => {
      const db = await openAlgorithmDatabase();
      const result = await setInfoSubscriptionOsAlert(db, profileKey, {
        cupId,
        enabled,
        toppingId,
      });
      await reload();
      emitSubscriptionsChanged(profileKey);
      return result;
    },
    [profileKey, reload],
  );

  return { state, toggle, setOsAlert };
}
