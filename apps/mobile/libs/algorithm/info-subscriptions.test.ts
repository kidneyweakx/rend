// §7.5 against real SQLite: only live toppings, no revision change, cascade.

import { describe, expect, test } from "bun:test";
import { createDefaultCup, type Cup, type CupsState, type Topping } from "@repo/core";
import {
  hasOsAlertSubscription,
  moveInfoSubscriptions,
  pruneInfoSubscriptions,
  readInfoSubscriptions,
  setInfoSubscription,
  setInfoSubscriptionOsAlert,
} from "./info-subscriptions";
import { createTestDatabase } from "./test-helpers";

const A = "account:u_a";
const B = "account:u_b";
const NOW = 1_800_000_000_000;

function topping(id: string, target = id): Topping {
  return {
    createdBy: "user",
    id,
    kind: "semantic",
    label: target,
    strength: "normal",
    target,
  };
}

function state(toppings: Topping[] = [topping("coffee")]): CupsState {
  const cup: Cup = {
    ...createDefaultCup({ id: "cup_daily", name: "日常杯", now: NOW }),
    toppings,
  };
  return { activeCupId: cup.id, cups: [cup] };
}

describe("setInfoSubscription", () => {
  test("subscribes a topping in the applied recipe without touching the cup", async () => {
    const db = await createTestDatabase();
    const cups = state();
    const before = JSON.stringify(cups);

    const result = await setInfoSubscription(db, A, cups, {
      cupId: "cup_daily",
      enabled: true,
      now: NOW,
      toppingId: "coffee",
    });

    expect(result.kind).toBe("subscribed");
    expect(await readInfoSubscriptions(db, A)).toEqual([
      { createdAt: NOW, cupId: "cup_daily", osAlertEnabled: false, toppingId: "coffee" },
    ]);
    // §7.5 「不增加 Cup revision」 — the recipe object is not an output at all.
    expect(JSON.stringify(cups)).toBe(before);
    expect(await readInfoSubscriptions(db, B)).toEqual([]);
  });

  test("refuses a topping that is not in that cup's applied recipe", async () => {
    const db = await createTestDatabase();

    const result = await setInfoSubscription(db, A, state(), {
      cupId: "cup_daily",
      enabled: true,
      now: NOW,
      toppingId: "draft-only",
    });

    expect(result.kind).toBe("topping_not_found");
    expect(await readInfoSubscriptions(db, A)).toEqual([]);
  });

  test("keeps the first createdAt when toggled on twice, and removes on off", async () => {
    const db = await createTestDatabase();
    const cups = state();
    const input = { cupId: "cup_daily", enabled: true, toppingId: "coffee" };
    await setInfoSubscription(db, A, cups, { ...input, now: NOW });
    await setInfoSubscription(db, A, cups, { ...input, now: NOW + 10 });

    expect((await readInfoSubscriptions(db, A))[0]?.createdAt).toBe(NOW);

    await setInfoSubscription(db, A, cups, { ...input, enabled: false, now: NOW });
    expect(await readInfoSubscriptions(db, A)).toEqual([]);
  });
});

describe("pruneInfoSubscriptions", () => {
  test("cascades removed toppings and deleted cups, and nothing else", async () => {
    const db = await createTestDatabase();
    const cups = state([topping("coffee"), topping("cats")]);
    for (const toppingId of ["coffee", "cats"]) {
      await setInfoSubscription(db, A, cups, {
        cupId: "cup_daily",
        enabled: true,
        now: NOW,
        toppingId,
      });
    }
    await db.runAsync(
      `INSERT INTO info_subscriptions
         (profile_key, cup_id, topping_id, os_alert_enabled, created_at)
       VALUES (?, 'cup_deleted', 'coffee', 0, 1)`,
      [A],
    );
    await setInfoSubscription(db, B, cups, {
      cupId: "cup_daily",
      enabled: true,
      now: NOW,
      toppingId: "cats",
    });

    const removed = await pruneInfoSubscriptions(db, A, state([topping("coffee")]));

    expect(removed).toBe(2);
    expect((await readInfoSubscriptions(db, A)).map((row) => row.toppingId)).toEqual([
      "coffee",
    ]);
    expect(await readInfoSubscriptions(db, B)).toHaveLength(1);
  });
});

describe("moveInfoSubscriptions", () => {
  test("moves rather than copies", async () => {
    const db = await createTestDatabase();
    await setInfoSubscription(db, "guest:x", state(), {
      cupId: "cup_daily",
      enabled: true,
      now: NOW,
      toppingId: "coffee",
    });

    expect(await moveInfoSubscriptions(db, "guest:x", A)).toEqual({
      count: 1,
      kind: "moved",
    });
    expect(await readInfoSubscriptions(db, "guest:x")).toEqual([]);
    expect(await readInfoSubscriptions(db, A)).toHaveLength(1);
    expect(await moveInfoSubscriptions(db, "guest:x", A)).toEqual({
      kind: "target_not_empty",
    });
  });
});

describe("setInfoSubscriptionOsAlert", () => {
  test("stores OS-alert intent on an existing bell, per profile, without touching the cup", async () => {
    const db = await createTestDatabase();
    const cups = state();
    const before = JSON.stringify(cups);
    await setInfoSubscription(db, A, cups, {
      cupId: "cup_daily",
      enabled: true,
      now: NOW,
      toppingId: "coffee",
    });
    expect(await hasOsAlertSubscription(db, A)).toBe(false);

    expect(
      await setInfoSubscriptionOsAlert(db, A, {
        cupId: "cup_daily",
        enabled: true,
        toppingId: "coffee",
      }),
    ).toEqual({ kind: "updated", enabled: true });
    expect(await readInfoSubscriptions(db, A)).toEqual([
      { createdAt: NOW, cupId: "cup_daily", osAlertEnabled: true, toppingId: "coffee" },
    ]);
    expect(await hasOsAlertSubscription(db, A)).toBe(true);
    expect(await hasOsAlertSubscription(db, B)).toBe(false);
    expect(JSON.stringify(cups)).toBe(before);

    // Re-toggling the bell on keeps both the first createdAt and the intent.
    await setInfoSubscription(db, A, cups, {
      cupId: "cup_daily",
      enabled: true,
      now: NOW + 1,
      toppingId: "coffee",
    });
    expect((await readInfoSubscriptions(db, A))[0]).toMatchObject({
      createdAt: NOW,
      osAlertEnabled: true,
    });
  });

  test("an OS alert rides on a bell: none without one, and it goes when the bell does", async () => {
    const db = await createTestDatabase();
    const cups = state();
    expect(
      await setInfoSubscriptionOsAlert(db, A, {
        cupId: "cup_daily",
        enabled: true,
        toppingId: "coffee",
      }),
    ).toEqual({ kind: "not_subscribed" });
    expect(await readInfoSubscriptions(db, A)).toEqual([]);

    await setInfoSubscription(db, A, cups, {
      cupId: "cup_daily",
      enabled: true,
      now: NOW,
      toppingId: "coffee",
    });
    await setInfoSubscriptionOsAlert(db, A, {
      cupId: "cup_daily",
      enabled: true,
      toppingId: "coffee",
    });
    await setInfoSubscription(db, A, cups, {
      cupId: "cup_daily",
      enabled: false,
      now: NOW,
      toppingId: "coffee",
    });
    expect(await hasOsAlertSubscription(db, A)).toBe(false);

    // A fresh bell starts inbox-only again.
    await setInfoSubscription(db, A, cups, {
      cupId: "cup_daily",
      enabled: true,
      now: NOW + 5,
      toppingId: "coffee",
    });
    expect((await readInfoSubscriptions(db, A))[0]?.osAlertEnabled).toBe(false);
  });
});
