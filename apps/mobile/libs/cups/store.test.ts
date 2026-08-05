import { describe, expect, test } from "bun:test";
import type { AvoidRule, CupsState, InfoSubscription } from "@repo/core";
import { accountProfileKey, guestProfileKey } from "../algorithm/profile";
import {
  avoidRulesKey,
  clearAvoidRulesSync,
  clearCupsSync,
  clearInfoSubscriptionsSync,
  cupsStateKey,
  infoSubscriptionsKey,
  readAvoidRulesSync,
  readCupsSync,
  readInfoSubscriptionsSync,
  writeAvoidRulesSync,
  writeCupsSync,
  writeInfoSubscriptionsSync,
  type SyncKeyValueStore,
} from "./store";

function createStore(
  initial: Record<string, string> = {},
): SyncKeyValueStore & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial));
  return {
    values,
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
  defaultCupName: "日常杯",
  newCupId: () => "cup_default",
  now: () => 1_800_000_000_000,
};

function avoid(overrides: Partial<AvoidRule> = {}): AvoidRule {
  return {
    id: "avoid-1",
    kind: "keyword",
    target: "政治",
    createdAt: 1_800_000_000_000,
    ...overrides,
  };
}

function subscription(
  overrides: Partial<InfoSubscription> = {},
): InfoSubscription {
  return {
    cupId: "cup_default",
    toppingId: "topping-coffee",
    osAlertEnabled: false,
    createdAt: 1_800_000_000_000,
    ...overrides,
  };
}

describe("profile-keyed cup state", () => {
  test("creates a core-validated default and keeps profiles isolated", () => {
    const store = createStore();
    const guest = guestProfileKey("install-a");
    const account = accountProfileKey("u-a");

    const created = readCupsSync(store, guest, DEFAULTS);
    expect(created).toEqual({
      activeCupId: "cup_default",
      cups: [
        {
          id: "cup_default",
          name: "日常杯",
          order: 0,
          sweetness: 50,
          ice: "normal",
          toppings: [],
          revision: 0,
          createdAt: 1_800_000_000_000,
          updatedAt: 1_800_000_000_000,
        },
      ],
    });

    const other = readCupsSync(store, account, {
      ...DEFAULTS,
      newCupId: () => "cup-account",
    });
    expect(other.activeCupId).toBe("cup-account");
    expect(readCupsSync(store, guest, DEFAULTS).activeCupId).toBe(
      "cup_default",
    );
  });

  test("drops malformed cup JSON and rebuilds the injected default", () => {
    const profileKey = guestProfileKey("install-b");
    const store = createStore({ [cupsStateKey(profileKey)]: "{not-json" });

    const state = readCupsSync(store, profileKey, {
      defaultCupName: "重建杯",
      newCupId: () => "cup-rebuilt",
      now: () => 42,
    });

    expect(state.cups[0]?.id).toBe("cup-rebuilt");
    expect(state.cups[0]?.name).toBe("重建杯");
    expect(state.cups[0]?.createdAt).toBe(42);
    expect(JSON.parse(store.getString(cupsStateKey(profileKey))!)).toEqual(
      state,
    );
  });

  test("validates writes and supports clearing the namespace record", () => {
    const profileKey = accountProfileKey("u-write");
    const store = createStore();
    const state = readCupsSync(store, profileKey, DEFAULTS);

    writeCupsSync(store, profileKey, state);
    expect(store.getString(cupsStateKey(profileKey))).toBe(
      JSON.stringify(state),
    );

    expect(() =>
      writeCupsSync(store, profileKey, {
        ...state,
        activeCupId: "missing",
      } as CupsState),
    ).toThrow();

    clearCupsSync(store, profileKey);
    expect(store.getString(cupsStateKey(profileKey))).toBeUndefined();
  });
});

describe("profile-keyed avoids and info subscriptions", () => {
  test("reads, writes, clears and isolates global declarations", () => {
    const store = createStore();
    const a = accountProfileKey("u-a");
    const b = accountProfileKey("u-b");

    writeAvoidRulesSync(store, a, [avoid()]);
    writeInfoSubscriptionsSync(store, a, [subscription()]);

    expect(readAvoidRulesSync(store, a)).toEqual([avoid()]);
    expect(readInfoSubscriptionsSync(store, a)).toEqual([subscription()]);
    expect(readAvoidRulesSync(store, b)).toEqual([]);
    expect(readInfoSubscriptionsSync(store, b)).toEqual([]);

    clearAvoidRulesSync(store, a);
    clearInfoSubscriptionsSync(store, a);
    expect(store.getString(avoidRulesKey(a))).toBeUndefined();
    expect(store.getString(infoSubscriptionsKey(a))).toBeUndefined();
  });

  test("drops malformed declaration arrays instead of returning plausible data", () => {
    const profileKey = guestProfileKey("install-c");
    const store = createStore({
      [avoidRulesKey(profileKey)]: '[{"id": 3}]',
      [infoSubscriptionsKey(profileKey)]: '{"cupId":"cup"}',
    });

    expect(readAvoidRulesSync(store, profileKey)).toEqual([]);
    expect(readInfoSubscriptionsSync(store, profileKey)).toEqual([]);
    expect(store.getString(avoidRulesKey(profileKey))).toBeUndefined();
    expect(store.getString(infoSubscriptionsKey(profileKey))).toBeUndefined();
  });
});
