import { describe, expect, test } from "bun:test";
import { accountProfileKey, guestProfileKey } from "../algorithm/profile";
import { viewportKey } from "../storage/keys";
import {
  readAvoidRulesSync,
  readCupsSync,
  readInfoSubscriptionsSync,
  writeAvoidRulesSync,
  writeCupsSync,
  writeInfoSubscriptionsSync,
  type SyncKeyValueStore,
} from "./store";
import { executeGuestMerge, planGuestMerge } from "./guest-merge";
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
    const guestCups = readCupsSync(store, guest, DEFAULTS);
    writeAvoidRulesSync(store, guest, [
      { id: "avoid-1", kind: "keyword", target: "政治", createdAt: 1 },
    ]);
    writeInfoSubscriptionsSync(store, guest, [
      {
        cupId: guestCups.activeCupId,
        toppingId: "topping-1",
        osAlertEnabled: true,
        createdAt: 1,
      },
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

  test("moves declared state once, deletes guest keys, and never moves unrelated state", () => {
    const store = createStore();
    const guest = guestProfileKey("install-once");
    const account = accountProfileKey("u-once");
    const guestCups = readCupsSync(store, guest, DEFAULTS);
    writeAvoidRulesSync(store, guest, [
      { id: "avoid-1", kind: "author", target: "u-loud", createdAt: 2 },
    ]);
    writeInfoSubscriptionsSync(store, guest, [
      {
        cupId: guestCups.activeCupId,
        toppingId: "topping-1",
        osAlertEnabled: false,
        createdAt: 2,
      },
    ]);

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
    expect(readInfoSubscriptionsSync(store, account)).toEqual([
      {
        cupId: guestCups.activeCupId,
        toppingId: "topping-1",
        osAlertEnabled: false,
        createdAt: 2,
      },
    ]);

    for (const key of [
      reservoirKey,
      embeddingsKey,
      historyKey,
      cursorKey,
      viewport,
    ]) {
      expect(store.getString(key)).toBe(`untouched:${key}`);
    }
    expect(executeGuestMerge(store, plan).kind).toBe("refused");
    expect(readCupsSync(store, guest, DEFAULTS).activeCupId).toBe(
      "guest-default",
    );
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
