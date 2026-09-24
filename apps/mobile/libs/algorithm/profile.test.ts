// §6.1's namespace, and the two ways of getting one.

import { describe, expect, test } from "bun:test";
import type { Session } from "@repo/core";
import { PREF_KEYS, viewportKey } from "../storage/keys";
import {
  accountProfileKey,
  clearProfile,
  clearProfileCache,
  clearProfileViewports,
  ensureInstallId,
  guestProfileKey,
  isGuestProfileKey,
  localProfileKey,
  type ProfileKeyStore,
} from "./profile";
import { ALGORITHM_TABLES } from "./schema";
import {
  seedDeviceFetchRows, createTestDatabase, makeCandidate, makePost } from "./test-helpers";
import { mergeCandidates } from "./reservoir";

function createStore(initial: Record<string, string> = {}): ProfileKeyStore {
  const values = new Map(Object.entries(initial));
  return {
    getAllKeys: () => [...values.keys()],
    getString: (key) => values.get(key),
    remove: (key) => values.delete(key),
    set: (key, value) => {
      values.set(key, value);
    },
  };
}

const SESSION: Session = {
  authMethods: [],
  fediverseHandle: "@u8d9b9551@xrend.app",
  handle: "軟爛的水豚",
  token: "token",
  userId: "u_8d9b9551",
  violentMode: false,
};

describe("localProfileKey", () => {
  test("derives from the account id when signed in", () => {
    const store = createStore({ [PREF_KEYS.session]: JSON.stringify(SESSION) });
    expect(localProfileKey(store)).toBe(accountProfileKey("u_8d9b9551"));
    expect(isGuestProfileKey(localProfileKey(store))).toBe(false);
  });

  test("two accounts never land on the same namespace", () => {
    const a = createStore({ [PREF_KEYS.session]: JSON.stringify(SESSION) });
    const b = createStore({
      [PREF_KEYS.session]: JSON.stringify({ ...SESSION, userId: "u_other" }),
    });
    expect(localProfileKey(a)).not.toBe(localProfileKey(b));
  });

  test("a guest gets an install id that is generated once and then reused", () => {
    const store = createStore();
    const first = localProfileKey(store);
    const second = localProfileKey(store);

    expect(first).toBe(second);
    expect(isGuestProfileKey(first)).toBe(true);
    expect(store.getString(PREF_KEYS.installId)).toBeTruthy();
  });

  test("the install id survives, so signing up later still finds the guest namespace (§6.1.1)", () => {
    const store = createStore();
    const asGuest = localProfileKey(store);

    store.set(PREF_KEYS.session, JSON.stringify(SESSION));
    expect(localProfileKey(store)).toBe(accountProfileKey(SESSION.userId));

    // The guest namespace is still nameable — §6.1.1 has to be able to move
    // *from* it, and a key that was thrown away on sign-in would take the cups
    // somebody made before signing up with it.
    expect(guestProfileKey(ensureInstallId(store))).toBe(asGuest);
  });

  test("a half-written session reads as a guest rather than as somebody", () => {
    const store = createStore({ [PREF_KEYS.session]: '{"userId": ' });
    expect(isGuestProfileKey(localProfileKey(store))).toBe(true);
  });

  test("a session that fails the schema reads as a guest", () => {
    const store = createStore({
      [PREF_KEYS.session]: JSON.stringify({ userId: 12 }),
    });
    expect(isGuestProfileKey(localProfileKey(store))).toBe(true);
  });

  test("generated ids differ between devices", () => {
    const first = ensureInstallId(createStore());
    const second = ensureInstallId(createStore());
    expect(first).not.toBe(second);
    expect(first.length).toBe(32);
  });
});

describe("clearProfile", () => {
  test("drops every table for one profile and nothing for the other", async () => {
    const db = await createTestDatabase();
    const mine = makePost();
    const theirs = makePost();
    await mergeCandidates(db, "account:u_a", [makeCandidate(mine)], 1);
    await mergeCandidates(db, "account:u_b", [makeCandidate(theirs)], 1);
    for (const profileKey of ["account:u_a", "account:u_b"]) {
      await db.runAsync(
        `INSERT INTO cup_history (profile_key, cup_id, post_id, state, at)
         VALUES (?, 'cup', 'p', 'shown', 1)`,
        [profileKey],
      );
      await db.runAsync(
        `INSERT INTO lane_cursors (profile_key, lane, cursor, exhausted, updated_at)
         VALUES (?, 'following', 'c', 0, 1)`,
        [profileKey],
      );
      await db.runAsync(
        `INSERT INTO post_embeddings
           (profile_key, post_id, model_version, dimension, embedding, computed_at)
         VALUES (?, 'p', 'v1', 2, ?, 1)`,
        [profileKey, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])],
      );
      await db.runAsync(
        `INSERT INTO rule_embeddings
           (profile_key, rule_id, target, model_version, dimension, embedding, computed_at)
         VALUES (?, 'rule', '咖啡', 'v1', 2, ?, 1)`,
        [profileKey, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])],
      );
      await db.runAsync(
        `INSERT INTO info_subscriptions (profile_key, cup_id, topping_id, created_at)
         VALUES (?, 'cup', 'topping', 1)`,
        [profileKey],
      );
      await db.runAsync(
        `INSERT INTO inbox_items (profile_key, post_id, cup_ids, primary_cup_id, created_at)
         VALUES (?, 'p', '["cup"]', 'cup', 1)`,
        [profileKey],
      );
      await db.runAsync(
        `INSERT INTO declined_suggestions (profile_key, target_hash, declined_at)
         VALUES (?, 'hash', 1)`,
        [profileKey],
      );
      await seedDeviceFetchRows(db, profileKey);
    }

    await clearProfile(db, "account:u_a");

    for (const table of ALGORITHM_TABLES) {
      const mineLeft = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM ${table} WHERE profile_key = 'account:u_a'`,
      );
      const theirsLeft = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM ${table} WHERE profile_key = 'account:u_b'`,
      );
      expect(mineLeft?.count).toBe(0);
      expect(theirsLeft?.count).toBeGreaterThan(0);
    }
  });
});

describe("clearProfileCache", () => {
  test("clears regenerable state but preserves info subscriptions and inbox items", async () => {
    const db = await createTestDatabase();
    await db.runAsync(
      `INSERT INTO info_subscriptions
       (profile_key, cup_id, topping_id, os_alert_enabled, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      ["account:u_a", "cup", "topping", 1, 1],
    );
    await db.runAsync(
      `INSERT INTO inbox_items
       (profile_key, post_id, cup_ids, primary_cup_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      ["account:u_a", "post", '["cup"]', "cup", 1],
    );
    await mergeCandidates(db, "account:u_a", [makeCandidate(makePost())], 1);

    await clearProfileCache(db, "account:u_a");

    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
        ["account:u_a"],
      ),
    ).toEqual({ count: 0 });
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM info_subscriptions WHERE profile_key = ?",
        ["account:u_a"],
      ),
    ).toEqual({ count: 1 });
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM inbox_items WHERE profile_key = ?",
        ["account:u_a"],
      ),
    ).toEqual({ count: 1 });
  });
});

describe("clearProfileViewports", () => {
  test("drops only this profile’s screenfuls", () => {
    const store = createStore({
      [viewportKey("account:u_a", "cup_daily")]: "[]",
      [viewportKey("account:u_a", "cup_evening")]: "[]",
      [viewportKey("account:u_b", "cup_daily")]: "[]",
      [viewportKey("guest:abc", "cup_daily")]: "[]",
    });

    clearProfileViewports(store, "account:u_a");

    expect(store.getAllKeys().sort()).toEqual(
      [
        viewportKey("account:u_b", "cup_daily"),
        viewportKey("guest:abc", "cup_daily"),
      ].sort(),
    );
  });

  test("a profile key that prefixes another is not swept with it", () => {
    const store = createStore({
      [viewportKey("account:u_a", "cup")]: "[]",
      [viewportKey("account:u_ab", "cup")]: "[]",
    });

    clearProfileViewports(store, "account:u_a");

    expect(store.getAllKeys()).toEqual([viewportKey("account:u_ab", "cup")]);
  });
});
