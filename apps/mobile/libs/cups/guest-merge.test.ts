import { describe, expect, test } from "bun:test";
import {
  readInfoSubscriptions,
  setInfoSubscription,
} from "../algorithm/info-subscriptions";
import { accountProfileKey, guestProfileKey } from "../algorithm/profile";
import { createTestDatabase } from "../algorithm/test-helpers";
import { viewportKey } from "../storage/keys";
import {
  readAvoidRulesSync,
  readCupsSync,
  writeAvoidRulesSync,
  writeCupsSync,
  type SyncKeyValueStore,
} from "./store";
import {
  executeGuestMerge,
  mergeGuestInfoSubscriptions,
  planGuestMerge,
} from "./guest-merge";
import {
  addDeviceSourceSync,
  readDeviceSourcesSync,
} from "../fediverse/device-sources";

function createStore(initial: Record<string, string> = {}): SyncKeyValueStore {
  const values = new Map(Object.entries(initial));
  return {
    getString: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
}

const DEFAULTS = {
  defaultCupName: "訪客日常",
  newCupId: () => "guest-default",
  now: () => 1_800_000_000_000,
};

describe("explicit guest to account merge", () => {
  test("previews concrete cup names and does not mutate until execution", () => {
    const store = createStore();
    const guest = guestProfileKey("install-merge");
    const account = accountProfileKey("u-merge");
    readCupsSync(store, guest, DEFAULTS);
    writeAvoidRulesSync(store, guest, [
      { id: "avoid-1", kind: "keyword", target: "政治", createdAt: 1 },
    ]);

    const plan = planGuestMerge(store, guest, account, DEFAULTS);

    expect(plan.kind).toBe("ready");
    if (plan.kind !== "ready") return;
    expect(plan.cupNames).toEqual(["訪客日常"]);
    expect(store.getString(`cups.state.v1.${account}`)).toBeUndefined();
    expect(readAvoidRulesSync(store, guest)).toHaveLength(1);
  });

  test("refuses a non-empty account target", () => {
    const store = createStore();
    const guest = guestProfileKey("install-target");
    const account = accountProfileKey("u-target");
    readCupsSync(store, guest, DEFAULTS);
    readCupsSync(store, account, {
      ...DEFAULTS,
      newCupId: () => "account-existing",
    });

    const plan = planGuestMerge(store, guest, account, DEFAULTS);

    expect(plan.kind).toBe("target_not_empty");
    expect(readCupsSync(store, account, DEFAULTS).activeCupId).toBe(
      "account-existing",
    );
    expect(readCupsSync(store, guest, DEFAULTS).activeCupId).toBe(
      "guest-default",
    );
  });

  test("moves declared state once, deletes guest keys, and never moves unrelated state", async () => {
    const store = createStore();
    const db = await createTestDatabase();
    const guest = guestProfileKey("install-once");
    const account = accountProfileKey("u-once");
    const plainCups = readCupsSync(store, guest, DEFAULTS);
    const guestCups = {
      ...plainCups,
      cups: plainCups.cups.map((cup) => ({
        ...cup,
        toppings: [
          {
            id: "topping-1",
            kind: "semantic" as const,
            label: "咖啡",
            strength: "normal" as const,
            target: "咖啡",
            createdBy: "user" as const,
          },
        ],
      })),
    };
    writeCupsSync(store, guest, guestCups);
    writeAvoidRulesSync(store, guest, [
      { id: "avoid-1", kind: "author", target: "u-loud", createdAt: 2 },
    ]);
    await setInfoSubscription(db, guest, guestCups, {
      cupId: guestCups.activeCupId,
      enabled: true,
      now: 2,
      toppingId: "topping-1",
    });

    const reservoirKey = `reservoir.v1.${guest}`;
    const embeddingsKey = `embeddings.v1.${guest}`;
    const historyKey = `history.v1.${guest}`;
    const cursorKey = `cursor.v1.${guest}`;
    const viewport = viewportKey(guest, guestCups.activeCupId);
    for (const key of [
      reservoirKey,
      embeddingsKey,
      historyKey,
      cursorKey,
      viewport,
    ]) {
      store.set(key, `untouched:${key}`);
    }

    const plan = planGuestMerge(store, guest, account, DEFAULTS);
    expect(plan.kind).toBe("ready");
    if (plan.kind !== "ready") return;

    const merged = executeGuestMerge(store, plan);
    expect(merged.kind).toBe("merged");
    expect(readCupsSync(store, account, DEFAULTS)).toEqual(guestCups);
    expect(readAvoidRulesSync(store, account)).toEqual([
      { id: "avoid-1", kind: "author", target: "u-loud", createdAt: 2 },
    ]);
    expect(await mergeGuestInfoSubscriptions(db, merged)).toBe(1);
    expect(await readInfoSubscriptions(db, account)).toEqual([
      {
        cupId: guestCups.activeCupId,
        toppingId: "topping-1",
        osAlertEnabled: false,
        createdAt: 2,
      },
    ]);
    expect(await readInfoSubscriptions(db, guest)).toEqual([]);

    for (const key of [
      reservoirKey,
      embeddingsKey,
      historyKey,
      cursorKey,
      viewport,
    ]) {
      expect(store.getString(key)).toBe(`untouched:${key}`);
    }
    const again = executeGuestMerge(store, plan);
    expect(again.kind).toBe("refused");
    expect(await mergeGuestInfoSubscriptions(db, again)).toBe(0);
    expect(readCupsSync(store, guest, DEFAULTS).activeCupId).toBe(
      "guest-default",
    );
  });

  test("never blends a guest's subscriptions into an account that has its own", async () => {
    const db = await createTestDatabase();
    const guest = guestProfileKey("install-blend");
    const account = accountProfileKey("u-blend");
    for (const [profileKey, cupId] of [
      [guest, "cup-guest"],
      [account, "cup-account"],
    ] as const) {
      await db.runAsync(
        `INSERT INTO info_subscriptions
           (profile_key, cup_id, topping_id, os_alert_enabled, created_at)
         VALUES (?, ?, 'topping', 0, 1)`,
        [profileKey, cupId],
      );
    }

    const moved = await mergeGuestInfoSubscriptions(db, {
      kind: "merged",
      moved: { avoidRuleCount: 0, cupCount: 1, deviceSourceCount: 0 },
      sourceProfileKey: guest,
      targetProfileKey: account,
    });

    expect(moved).toBe(0);
    expect((await readInfoSubscriptions(db, account)).map((row) => row.cupId)).toEqual([
      "cup-account",
    ]);
    expect((await readInfoSubscriptions(db, guest)).map((row) => row.cupId)).toEqual([
      "cup-guest",
    ]);
  });

  test("a guest's phone-side sources are named in the plan and move with the cups", () => {
    const store = createStore();
    const guest = guestProfileKey("install-sources");
    const account = accountProfileKey("u-sources");
    readCupsSync(store, guest, DEFAULTS);
    addDeviceSourceSync(store, guest, {
      source: { kind: "actor", host: "matters.town", user: "hi176" },
      category: "soft_daily",
    });

    const plan = planGuestMerge(store, guest, account, DEFAULTS);
    expect(plan.kind).toBe("ready");
    if (plan.kind !== "ready") return;
    expect(plan.sourceLabels).toEqual(["@hi176@matters.town"]);

    const result = executeGuestMerge(store, plan);
    expect(result.kind).toBe("merged");
    expect(readDeviceSourcesSync(store, account).map((entry) => entry.id)).toEqual([
      "actor:matters.town:hi176",
    ]);
    expect(readDeviceSourcesSync(store, guest)).toEqual([]);
  });
});
