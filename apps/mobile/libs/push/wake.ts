// What happens when the server nudges this device (§15.3 steps 4–6).
//
// The push carries nothing but `{ kind: 'wake', generation }`. Everything worth
// saying is decided here, on the device, after one bounded sync:
//
//   1. the payload must parse as core's `PushWakeDataSchema` — anything else is
//      not ours to act on;
//   2. it must be for **this** profile's registration, at **this** generation.
//      A wake addressed to the account that owned this token before a logout or
//      account switch is dropped before any network or SQLite work (§15.3
//      「晚到的 wake task 若 profile key 或 token generation 不符，直接丟棄」);
//   3. one candidate sync, through the same per-profile single flight as the
//      foreground and pull-to-refresh (§6.3) — not a second sync path;
//   4. the Info Inbox generation that runs after every foreground sync. The
//      inbox updates regardless of what follows: quiet hours, a denied
//      permission and the app being open all still leave the item there;
//   5. a local notification only for a **new** item that matched a topping
//      whose OS alert is on, outside quiet hours, with permission granted.
//      No new item, no alert — never a generic 「可能有新東西」 (A13, §15.3.6).
//
// Profile and generation are checked again after each await: the person can
// sign out while the sync is in flight, and an alert about account A's cup must
// not appear on a phone B is now using.
//
// Every dependency is injected so the whole decision runs under `bun test`.

import {
  PushWakeDataSchema,
  type InfoSubscription,
  type PushWakeData,
} from "@repo/core";
import * as v from "valibot";
import type { NewInboxItem } from "../algorithm/inbox";
import { isWithinQuietHours, type QuietHours } from "./quiet-hours";
import type { PushRegistration } from "./store";

export type WakeOutcome =
  | { kind: "ignored"; reason: "not_a_wake" }
  | { kind: "dropped"; reason: "guest" | "unregistered" | "generation" | "profile_changed" }
  | { kind: "sync_failed" }
  | { kind: "inbox_only"; reason: "no_new_item" | "no_alert_topping" | "foreground" | "permission" | "quiet_hours"; inserted: number }
  | { kind: "notified"; postId: string; inserted: number };

export type WakeSyncStatus = "ok" | "stale" | "failed";

export interface WakeDependencies {
  /** `localProfileKey(prefs)` — read fresh each time, it can change mid-wake. */
  currentProfileKey(): string;
  isAccountProfile(profileKey: string): boolean;
  readRegistration(profileKey: string): PushRegistration | null;
  /** One bounded sync through the shared single flight. */
  sync(profileKey: string): Promise<WakeSyncStatus>;
  /** The inbox pass; returns the items it actually inserted. */
  backfillInbox(profileKey: string): Promise<readonly NewInboxItem[]>;
  readInfoSubscriptions(profileKey: string): Promise<readonly InfoSubscription[]>;
  /** App on screen: the bell already shows it, no OS alert on top. */
  isForeground(): boolean;
  permissionGranted(): Promise<boolean>;
  readQuietHours(profileKey: string): QuietHours;
  now(): Date;
  notify(item: NewInboxItem, profileKey: string): Promise<void>;
}

/**
 * Pull `{ kind, generation }` out of whatever the platform handed the task.
 *
 * Expo's delivery shape differs by platform and SDK: the data can arrive as a
 * JSON string (`dataString`, or `body` on Android), as an object under `body`
 * (iOS userInfo), or flat. Each candidate is run through core's schema; the
 * first one that parses wins, and nothing that does not parse is acted on.
 */
export function extractWakeData(payload: unknown): PushWakeData | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  // A notification *response* (Android action tap) is not a wake.
  if ("actionIdentifier" in record) return null;

  const data = record.data;
  const containers = [data, record];
  const candidates: unknown[] = [];
  for (const container of containers) {
    if (typeof container !== "object" || container === null) continue;
    const fields = container as Record<string, unknown>;
    candidates.push(fields.dataString, fields.body, fields.data, container);
  }
  for (const candidate of candidates) {
    const parsed = parseCandidate(candidate);
    if (parsed) return parsed;
  }
  return null;
}

function parseCandidate(candidate: unknown): PushWakeData | null {
  let value = candidate;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const parsed = v.safeParse(PushWakeDataSchema, value);
  return parsed.success ? parsed.output : null;
}

export async function handleWake(
  payload: unknown,
  deps: WakeDependencies,
): Promise<WakeOutcome> {
  const wake = extractWakeData(payload);
  if (!wake) return { kind: "ignored", reason: "not_a_wake" };

  const profileKey = deps.currentProfileKey();
  if (!deps.isAccountProfile(profileKey)) return { kind: "dropped", reason: "guest" };

  const stillCurrent = (): WakeOutcome | null => {
    if (deps.currentProfileKey() !== profileKey) {
      return { kind: "dropped", reason: "profile_changed" };
    }
    const registration = deps.readRegistration(profileKey);
    if (!registration) return { kind: "dropped", reason: "unregistered" };
    if (registration.generation !== wake.generation) {
      return { kind: "dropped", reason: "generation" };
    }
    return null;
  };

  const before = stillCurrent();
  if (before) return before;

  const synced = await deps.sync(profileKey);
  if (synced === "stale") return { kind: "dropped", reason: "profile_changed" };
  if (synced === "failed") return { kind: "sync_failed" };
  const afterSync = stillCurrent();
  if (afterSync) return afterSync;

  const inserted = await deps.backfillInbox(profileKey);
  const afterInbox = stillCurrent();
  if (afterInbox) return afterInbox;
  if (inserted.length === 0) {
    return { kind: "inbox_only", reason: "no_new_item", inserted: 0 };
  }

  const alerting = alertingItem(inserted, await deps.readInfoSubscriptions(profileKey));
  if (!alerting) {
    return { kind: "inbox_only", reason: "no_alert_topping", inserted: inserted.length };
  }
  if (deps.isForeground()) {
    return { kind: "inbox_only", reason: "foreground", inserted: inserted.length };
  }
  if (!(await deps.permissionGranted())) {
    return { kind: "inbox_only", reason: "permission", inserted: inserted.length };
  }
  if (isWithinQuietHours(deps.readQuietHours(profileKey), deps.now())) {
    return { kind: "inbox_only", reason: "quiet_hours", inserted: inserted.length };
  }

  const beforeNotify = stillCurrent();
  if (beforeNotify) return beforeNotify;
  await deps.notify(alerting, profileKey);
  return { kind: "notified", postId: alerting.post.id, inserted: inserted.length };
}

/**
 * The first new item that a topping with its OS alert on asked for.
 *
 * Per topping, as §7.5 defines `osAlertEnabled`: an item that only matched
 * toppings whose bell is inbox-only stays in the inbox. One alert per wake at
 * most — two cups finding something in the same sync is still one interruption.
 */
export function alertingItem(
  items: readonly NewInboxItem[],
  subscriptions: readonly InfoSubscription[],
): NewInboxItem | null {
  const alerting = new Set(
    subscriptions
      .filter((subscription) => subscription.osAlertEnabled)
      .map((subscription) => `${subscription.cupId}\u0000${subscription.toppingId}`),
  );
  if (alerting.size === 0) return null;
  return (
    items.find((item) =>
      item.matched.some((match) => alerting.has(`${match.cupId}\u0000${match.toppingId}`)),
    ) ?? null
  );
}

/** The topping label an alert is about, for its title. */
export function alertLabel(
  item: NewInboxItem,
  subscriptions: readonly InfoSubscription[],
): string | null {
  const alerting = new Set(
    subscriptions
      .filter((subscription) => subscription.osAlertEnabled)
      .map((subscription) => `${subscription.cupId}\u0000${subscription.toppingId}`),
  );
  return (
    item.matched.find((match) => alerting.has(`${match.cupId}\u0000${match.toppingId}`))
      ?.label ??
    item.matched[0]?.label ??
    null
  );
}

/** What a local alert carries, so a tap can find its inbox item again. */
export const InboxAlertDataSchema = v.object({
  kind: v.literal("inbox"),
  postId: v.pipe(v.string(), v.minLength(1)),
  profileKey: v.string(),
});

export type InboxAlertData = v.InferOutput<typeof InboxAlertDataSchema>;

export function inboxAlertData(postId: string, profileKey: string): InboxAlertData {
  return { kind: "inbox", postId, profileKey };
}

/**
 * The inbox item a tapped alert should open, or null.
 *
 * An alert raised for another profile (someone signed out since) opens nothing
 * — its item lives in a namespace this session cannot read, and opening the
 * current profile's inbox under it would be the wrong person's list.
 */
export function inboxRouteForAlert(data: unknown, currentProfileKey: string): string | null {
  const parsed = v.safeParse(InboxAlertDataSchema, data);
  if (!parsed.success) return null;
  if (parsed.output.profileKey !== currentProfileKey) return null;
  return parsed.output.postId;
}

/** Alert text is the post's own words, cut to something a banner can hold. */
export const ALERT_BODY_MAX = 120;

export function alertBody(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length <= ALERT_BODY_MAX ? flat : `${chars.slice(0, ALERT_BODY_MAX - 1).join("")}…`;
}
