// §15.3 on the device: a content-free wake → one sync → the inbox → at most
// one local alert, and only when a new item is worth it. Every drop path is a
// test: not a wake, a guest, another profile's generation, a profile switch
// mid-sync, no new item, no alerting topping, foreground, permission denied,
// quiet hours.

import { describe, expect, test } from "bun:test";
import {
  createDefaultCup,
  type CupsState,
  type InfoSubscription,
  type Topping,
} from "@repo/core";
import type { NewInboxItem } from "../algorithm/inbox";
import { readInboxItems } from "../algorithm/inbox";
import {
  readInfoSubscriptions,
  setInfoSubscription,
  setInfoSubscriptionOsAlert,
} from "../algorithm/info-subscriptions";
import { mergeCandidates } from "../algorithm/reservoir";
import { createTestDatabase, makeCandidate, makePost } from "../algorithm/test-helpers";
import { backfillInboxItems } from "../inbox/generate";
import { DEFAULT_QUIET_HOURS, type QuietHours } from "./quiet-hours";
import type { PushRegistration } from "./store";
import {
  alertBody,
  alertingItem,
  extractWakeData,
  handleWake,
  inboxAlertData,
  inboxRouteForAlert,
  type WakeDependencies,
  type WakeSyncStatus,
} from "./wake";

const A = "account:u_a";
const B = "account:u_b";
const GUEST = "guest:abc";
const NOW = 1_800_000_000_000;
/** Taipei-noon-ish on the device clock: outside the default quiet hours. */
const NOON = new Date(2026, 8, 24, 12, 10);
const MIDNIGHT = new Date(2026, 8, 25, 0, 30);

const WAKE = { kind: "wake", generation: "gen-a" } as const;

function registration(generation = "gen-a"): PushRegistration {
  return {
    token: "ExponentPushToken[device]",
    generation,
    wakeEnabled: true,
    registeredAt: NOW,
  };
}

function item(postId: string, toppingId = "coffee", cupId = "cup_a"): NewInboxItem {
  return {
    post: makePost({ id: postId, text: `${postId} 咖啡` }),
    cupIds: [cupId],
    primaryCupId: cupId,
    matched: [{ cupId, toppingId, label: "咖啡" }],
    createdAt: NOW,
  };
}

function subscription(toppingId: string, osAlertEnabled: boolean): InfoSubscription {
  return { cupId: "cup_a", toppingId, osAlertEnabled, createdAt: NOW - 1000 };
}

interface Harness {
  deps: WakeDependencies;
  calls: string[];
  notified: NewInboxItem[];
  state: {
    profileKey: string;
    registrations: Map<string, PushRegistration>;
    inserted: NewInboxItem[];
    subscriptions: InfoSubscription[];
    foreground: boolean;
    permission: boolean;
    quiet: QuietHours;
    now: Date;
    syncStatus: WakeSyncStatus;
    duringSync?: () => void;
  };
}

function harness(overrides: Partial<Harness["state"]> = {}): Harness {
  const calls: string[] = [];
  const notified: NewInboxItem[] = [];
  const state: Harness["state"] = {
    profileKey: A,
    registrations: new Map([[A, registration()]]),
    inserted: [item("p1")],
    subscriptions: [subscription("coffee", true)],
    foreground: false,
    permission: true,
    quiet: DEFAULT_QUIET_HOURS,
    now: NOON,
    syncStatus: "ok",
    ...overrides,
  };
  const deps: WakeDependencies = {
    currentProfileKey: () => state.profileKey,
    isAccountProfile: (profileKey) => profileKey.startsWith("account:"),
    readRegistration: (profileKey) => state.registrations.get(profileKey) ?? null,
    sync: async (profileKey) => {
      calls.push(`sync:${profileKey}`);
      state.duringSync?.();
      return state.syncStatus;
    },
    backfillInbox: async (profileKey) => {
      calls.push(`inbox:${profileKey}`);
      return state.inserted;
    },
    readInfoSubscriptions: async () => state.subscriptions,
    isForeground: () => state.foreground,
    permissionGranted: async () => state.permission,
    readQuietHours: () => state.quiet,
    now: () => state.now,
    notify: async (alert, profileKey) => {
      calls.push(`notify:${profileKey}:${alert.post.id}`);
      notified.push(alert);
    },
  };
  return { deps, calls, notified, state };
}

describe("extractWakeData", () => {
  test("accepts the wake wherever the platform put it", () => {
    expect(extractWakeData({ data: { dataString: JSON.stringify(WAKE) } })).toEqual(WAKE);
    expect(extractWakeData({ data: { body: WAKE } })).toEqual(WAKE);
    expect(extractWakeData({ data: { body: JSON.stringify(WAKE) } })).toEqual(WAKE);
    expect(extractWakeData({ data: WAKE, notification: null })).toEqual(WAKE);
    // Expo's own bookkeeping keys ride along; the core schema is not strict.
    expect(
      extractWakeData({ data: { body: { ...WAKE, experienceId: "@x/xrend" } } }),
    ).toEqual(WAKE);
  });

  test("anything that is not a wake is not acted on", () => {
    expect(extractWakeData(null)).toBeNull();
    expect(extractWakeData("wake")).toBeNull();
    expect(extractWakeData({ data: { dataString: "{broken" } })).toBeNull();
    expect(extractWakeData({ data: { body: { kind: "alert", generation: "g" } } })).toBeNull();
    expect(extractWakeData({ data: { body: { kind: "wake" } } })).toBeNull();
    expect(extractWakeData({ data: { body: { kind: "wake", generation: 7 } } })).toBeNull();
    // An Android action tap is a response, not a wake.
    expect(
      extractWakeData({ actionIdentifier: "default", data: { body: WAKE } }),
    ).toBeNull();
  });
});

describe("handleWake", () => {
  test("a valid wake syncs once, fills the inbox, and alerts about the new item", async () => {
    const h = harness();
    const outcome = await handleWake({ data: { body: WAKE } }, h.deps);
    expect(outcome).toEqual({ kind: "notified", postId: "p1", inserted: 1 });
    expect(h.calls).toEqual([`sync:${A}`, `inbox:${A}`, `notify:${A}:p1`]);
  });

  test("an invalid payload does nothing at all", async () => {
    const h = harness();
    expect(await handleWake({ data: { body: { title: "新東西" } } }, h.deps)).toEqual({
      kind: "ignored",
      reason: "not_a_wake",
    });
    expect(h.calls).toEqual([]);
  });

  test("another generation is dropped before any sync (logout / account switch)", async () => {
    const h = harness({ registrations: new Map([[A, registration("gen-new")]]) });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "dropped",
      reason: "generation",
    });
    expect(h.calls).toEqual([]);
  });

  test("a wake for a profile this device no longer has registered is dropped", async () => {
    // B signed in after A signed out; A's generation lives in A's namespace.
    const h = harness({
      profileKey: B,
      registrations: new Map([[A, registration()]]),
    });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "dropped",
      reason: "unregistered",
    });
    expect(h.calls).toEqual([]);
  });

  test("a guest never acts on a wake", async () => {
    const h = harness({ profileKey: GUEST });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "dropped",
      reason: "guest",
    });
    expect(h.calls).toEqual([]);
  });

  test("signing out while the sync is in flight drops the rest", async () => {
    const h = harness();
    h.state.duringSync = () => {
      h.state.profileKey = GUEST;
    };
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "dropped",
      reason: "profile_changed",
    });
    expect(h.calls).toEqual([`sync:${A}`]);
  });

  test("a generation that changes mid-sync drops the rest", async () => {
    const h = harness();
    h.state.duringSync = () => {
      h.state.registrations.set(A, registration("gen-moved"));
    };
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "dropped",
      reason: "generation",
    });
    expect(h.notified).toEqual([]);
  });

  test("a stale sync (the coordinator saw the profile change) is a drop", async () => {
    const h = harness({ syncStatus: "stale" });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "dropped",
      reason: "profile_changed",
    });
    expect(h.calls).toEqual([`sync:${A}`]);
  });

  test("a failed sync makes no alert — and no generic one either", async () => {
    const h = harness({ syncStatus: "failed" });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({ kind: "sync_failed" });
    expect(h.notified).toEqual([]);
  });

  test("no new item, no alert (A13)", async () => {
    const h = harness({ inserted: [] });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "inbox_only",
      reason: "no_new_item",
      inserted: 0,
    });
    expect(h.notified).toEqual([]);
  });

  test("an item only an inbox-only topping asked for stays in the inbox", async () => {
    const h = harness({
      inserted: [item("p_tea", "tea")],
      subscriptions: [subscription("tea", false), subscription("coffee", true)],
    });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "inbox_only",
      reason: "no_alert_topping",
      inserted: 1,
    });
    expect(h.notified).toEqual([]);
  });

  test("permission denied: the inbox still got its item, nothing pops up", async () => {
    const h = harness({ permission: false });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "inbox_only",
      reason: "permission",
      inserted: 1,
    });
    expect(h.calls).toEqual([`sync:${A}`, `inbox:${A}`]);
  });

  test("inside quiet hours: inbox updated, no OS alert", async () => {
    const h = harness({ now: MIDNIGHT });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "inbox_only",
      reason: "quiet_hours",
      inserted: 1,
    });
    expect(h.calls).toEqual([`sync:${A}`, `inbox:${A}`]);
  });

  test("quiet hours turned off: midnight alerts too", async () => {
    const h = harness({ now: MIDNIGHT, quiet: { ...DEFAULT_QUIET_HOURS, enabled: false } });
    expect((await handleWake({ data: { body: WAKE } }, h.deps)).kind).toBe("notified");
  });

  test("app on screen: the bell shows it, no OS alert on top", async () => {
    const h = harness({ foreground: true });
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "inbox_only",
      reason: "foreground",
      inserted: 1,
    });
  });

  test("two new items are still one interruption", async () => {
    const h = harness({ inserted: [item("p1"), item("p2", "coffee", "cup_b")] });
    await handleWake({ data: { body: WAKE } }, h.deps);
    expect(h.notified.map((alert) => alert.post.id)).toEqual(["p1"]);
  });
});

describe("wake → real inbox", () => {
  const coffee: Topping = {
    createdBy: "user",
    id: "coffee",
    kind: "semantic",
    label: "咖啡",
    strength: "normal",
    target: "咖啡",
  };
  const cups: CupsState = {
    activeCupId: "cup_a",
    cups: [{ ...createDefaultCup({ id: "cup_a", name: "日常杯", now: NOW }), toppings: [coffee] }],
  };

  async function realHarness(osAlert: boolean) {
    const db = await createTestDatabase();
    await setInfoSubscription(db, A, cups, {
      cupId: "cup_a",
      enabled: true,
      now: NOW - 1000,
      toppingId: "coffee",
    });
    if (osAlert) {
      await setInfoSubscriptionOsAlert(db, A, { cupId: "cup_a", toppingId: "coffee", enabled: true });
    }
    const h = harness();
    let nextPost = 0;
    h.deps.sync = async (profileKey) => {
      // Stands in for one candidate sync committing to the reservoir.
      nextPost += 1;
      await mergeCandidates(
        db,
        profileKey,
        [makeCandidate(makePost({ createdAt: NOW, id: `p${nextPost}`, text: "今天的咖啡" }))],
        NOW,
      );
      return "ok";
    };
    h.deps.backfillInbox = (profileKey) =>
      backfillInboxItems(db, profileKey, { avoids: [], cups, mode: "normal", now: NOW });
    h.deps.readInfoSubscriptions = (profileKey) => readInfoSubscriptions(db, profileKey);
    return { db, h };
  }

  test("the alert is the item the inbox just made, and the next wake has nothing new", async () => {
    const { db, h } = await realHarness(true);

    const first = await handleWake({ data: { body: WAKE } }, h.deps);
    expect(first).toEqual({ kind: "notified", postId: "p1", inserted: 1 });
    expect((await readInboxItems(db, A)).map((row) => row.postId)).toEqual(["p1"]);

    // Same six-hour window: the second post is in the reservoir, but the cup
    // already had its item, so nothing is new and nothing pops up.
    const second = await handleWake({ data: { body: WAKE } }, h.deps);
    expect(second).toEqual({ kind: "inbox_only", reason: "no_new_item", inserted: 0 });
    expect(h.notified.map((alert) => alert.post.id)).toEqual(["p1"]);
  });

  test("bell on, OS alert off: the item is made, no alert", async () => {
    const { db, h } = await realHarness(false);
    expect(await handleWake({ data: { body: WAKE } }, h.deps)).toEqual({
      kind: "inbox_only",
      reason: "no_alert_topping",
      inserted: 1,
    });
    expect(await readInboxItems(db, A)).toHaveLength(1);
  });
});

describe("alert helpers", () => {
  test("alertingItem needs an OS-alert topping among the matches", () => {
    expect(alertingItem([item("p1")], [subscription("coffee", false)])).toBeNull();
    expect(alertingItem([item("p1")], [])).toBeNull();
    expect(alertingItem([item("p1")], [subscription("coffee", true)])?.post.id).toBe("p1");
  });

  test("a tapped alert opens its item only in the profile it was raised for", () => {
    const data = inboxAlertData("p1", A);
    expect(inboxRouteForAlert(data, A)).toBe("p1");
    expect(inboxRouteForAlert(data, B)).toBeNull();
    expect(inboxRouteForAlert({ kind: "wake", generation: "g" }, A)).toBeNull();
    expect(inboxRouteForAlert(undefined, A)).toBeNull();
  });

  test("alert text is the post's own words, cut short", () => {
    expect(alertBody("  今天\n喝咖啡  ")).toBe("今天 喝咖啡");
    const long = "咖".repeat(300);
    const body = alertBody(long);
    expect([...body]).toHaveLength(120);
    expect(body.endsWith("…")).toBe(true);
  });
});
