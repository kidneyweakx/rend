import { describe, expect, test } from "bun:test";
import { PREF_KEYS, viewportKey } from "../storage/keys";
import {
  accountProfileKey,
  guestProfileKey,
  type ProfileKeyStore,
} from "../algorithm/profile";
import {
  AVOID_RULES_KEY_PREFIX,
  CUPS_STATE_KEY_PREFIX,
  INFO_SUBSCRIPTIONS_KEY_PREFIX,
} from "../cups/store";
import { ALGORITHM_TABLES } from "../algorithm/schema";
import {
  seedDeviceFetchRows,
  createTestDatabase,
  makeCandidate,
  makePost,
} from "../algorithm/test-helpers";
import { mergeCandidates } from "../algorithm/reservoir";
import { clearLocalAccountState } from "./local-account-state";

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

function profileStateKeys(profileKey: string): string[] {
  return [
    `${CUPS_STATE_KEY_PREFIX}${profileKey}`,
    `${AVOID_RULES_KEY_PREFIX}${profileKey}`,
    `${INFO_SUBSCRIPTIONS_KEY_PREFIX}${profileKey}`,
  ];
}

async function seedAlgorithmState(
  db: Awaited<ReturnType<typeof createTestDatabase>>,
  profileKey: string,
  suffix: string,
): Promise<void> {
  const post = makePost({
    author: { handle: `author-${suffix}`, id: `author-${suffix}` },
    id: `post-${suffix}`,
  });
  await mergeCandidates(db, profileKey, [makeCandidate(post)], 1);
  await db.runAsync(
    `INSERT INTO cup_history (profile_key, cup_id, post_id, state, at)
     VALUES (?, ?, ?, 'shown', 1)`,
    [profileKey, `cup-${suffix}`, post.id],
  );
  await db.runAsync(
    `INSERT INTO lane_cursors
       (profile_key, lane, cursor, exhausted, covered_since, updated_at)
     VALUES (?, 'following', ?, 0, NULL, 1)`,
    [profileKey, `cursor-${suffix}`],
  );
  await db.runAsync(
    `INSERT INTO post_embeddings
       (profile_key, post_id, model_version, dimension, embedding, computed_at)
     VALUES (?, ?, 'model-v1', 2, ?, 1)`,
    [profileKey, post.id, new Uint8Array([1, 2])],
  );
  await db.runAsync(
    `INSERT INTO rule_embeddings
       (profile_key, rule_id, target, model_version, dimension, embedding, computed_at)
     VALUES (?, ?, '咖啡', 'model-v1', 2, ?, 1)`,
    [profileKey, `rule-${suffix}`, new Uint8Array([1, 2])],
  );
  await db.runAsync(
    `INSERT INTO info_subscriptions
       (profile_key, cup_id, topping_id, os_alert_enabled, created_at)
     VALUES (?, ?, ?, 1, 1)`,
    [profileKey, `cup-${suffix}`, `topping-${suffix}`],
  );
  await db.runAsync(
    `INSERT INTO inbox_items
       (profile_key, post_id, cup_ids, primary_cup_id, created_at)
     VALUES (?, ?, ?, ?, 1)`,
    [profileKey, post.id, JSON.stringify([`cup-${suffix}`]), `cup-${suffix}`],
  );  await seedDeviceFetchRows(db, profileKey);
}

async function countRows(
  db: Awaited<ReturnType<typeof createTestDatabase>>,
  table: (typeof ALGORITHM_TABLES)[number],
  profileKey: string,
): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM ${table} WHERE profile_key = ?`,
    [profileKey],
  );
  return row?.count ?? 0;
}

describe("clearLocalAccountState", () => {
  test("clears account A state without touching guest, account B, or preferences", async () => {
    const accountA = accountProfileKey("u_a");
    const accountB = accountProfileKey("u_b");
    const guest = guestProfileKey("device");
    const prefs = createStore({
      [PREF_KEYS.installId]: "device",
      [PREF_KEYS.themeMode]: "dark",
      [PREF_KEYS.language]: "zh-Hant",
    });
    const viewport = createStore();

    for (const profileKey of [accountA, accountB, guest]) {
      for (const key of profileStateKeys(profileKey)) {
        prefs.set(key, `state:${profileKey}`);
      }
    }
    viewport.set(viewportKey(accountA, "cup-a"), "account-a-viewport");
    viewport.set(viewportKey(accountA, "cup-b"), "account-a-second-viewport");
    viewport.set(viewportKey(accountB, "cup-b"), "account-b-viewport");
    viewport.set(viewportKey(guest, "cup-guest"), "guest-viewport");

    const db = await createTestDatabase();
    await clearLocalAccountState(accountA, { db, prefs, viewport });

    expect(prefs.getAllKeys().sort()).toEqual(
      [
        PREF_KEYS.installId,
        PREF_KEYS.themeMode,
        PREF_KEYS.language,
        ...profileStateKeys(accountB),
        ...profileStateKeys(guest),
      ].sort(),
    );
    expect(viewport.getAllKeys().sort()).toEqual(
      [viewportKey(accountB, "cup-b"), viewportKey(guest, "cup-guest")].sort(),
    );
  });

  test("delegates SQLite cleanup across every algorithm table and preserves other profiles", async () => {
    const accountA = accountProfileKey("u_a");
    const accountB = accountProfileKey("u_b");
    const guest = guestProfileKey("device");
    const db = await createTestDatabase();
    const prefs = createStore();
    const viewport = createStore();

    await seedAlgorithmState(db, accountA, "a");
    await seedAlgorithmState(db, accountB, "b");
    await seedAlgorithmState(db, guest, "guest");

    await clearLocalAccountState(accountA, { db, prefs, viewport });

    for (const table of ALGORITHM_TABLES) {
      expect(await countRows(db, table, accountA)).toBe(0);
      expect(await countRows(db, table, accountB)).toBe(1);
      expect(await countRows(db, table, guest)).toBe(1);
    }
  });
});
