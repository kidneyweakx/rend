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
  readCupsSync,
} from "../cups/store";
import { cupDraftKey } from "../cups/draft";
import { ALGORITHM_TABLES } from "../algorithm/schema";
import {
  seedDeviceFetchRows,
  createTestDatabase,
  makeCandidate,
  makePost,
} from "../algorithm/test-helpers";
import { mergeCandidates } from "../algorithm/reservoir";
import { readCursors } from "../algorithm/reservoir";
import {
  clearLocalAccountState,
  resetLocalAlgorithm,
} from "./local-account-state";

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
  );
  await db.runAsync(
    `INSERT INTO declined_suggestions (profile_key, target_hash, declined_at)
     VALUES (?, ?, 1)`,
    [profileKey, `hash-${suffix}`],
  );
  await seedDeviceFetchRows(db, profileKey);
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

describe("resetLocalAlgorithm", () => {
  test("wipes every §13.3 item for one profile and rebuilds one empty 日常杯", async () => {
    const accountA = accountProfileKey("u_a");
    const accountB = accountProfileKey("u_b");
    const db = await createTestDatabase();
    const prefs = createStore({ [PREF_KEYS.themeMode]: "dark" });
    const viewport = createStore();
    const cache = createStore();

    for (const profileKey of [accountA, accountB]) {
      for (const key of profileStateKeys(profileKey)) {
        prefs.set(key, `state:${profileKey}`);
      }
      viewport.set(viewportKey(profileKey, "cup"), "[]");
      cache.set(cupDraftKey(profileKey, "cup"), "{}");
    }
    await seedAlgorithmState(db, accountA, "a");
    await seedAlgorithmState(db, accountB, "b");

    const state = await resetLocalAlgorithm(accountA, {
      cache,
      db,
      defaultCupName: "日常杯",
      newCupId: () => "cup_fresh",
      now: () => 5,
      prefs,
      viewport,
    });

    // One empty default cup, persisted — not merely returned.
    expect(state.cups).toHaveLength(1);
    expect(state.cups[0]).toMatchObject({
      id: "cup_fresh",
      name: "日常杯",
      revision: 0,
      toppings: [],
    });
    expect(readCupsSync(prefs, accountA)).toEqual(state);
    expect(prefs.getString(`${AVOID_RULES_KEY_PREFIX}${accountA}`)).toBeUndefined();

    // Info subscriptions, inbox, policy cursor, histories, cooldown hashes…
    for (const table of ALGORITHM_TABLES) {
      expect(await countRows(db, table, accountA)).toBe(0);
      expect(await countRows(db, table, accountB)).toBe(1);
    }
    expect((await readCursors(db, accountA)).policy.cursor).toBeNull();
    // …first-paint snapshots and unapplied drafts.
    expect(viewport.getAllKeys()).toEqual([viewportKey(accountB, "cup")]);
    expect(cache.getAllKeys()).toEqual([cupDraftKey(accountB, "cup")]);
    // Unrelated preferences stay.
    expect(prefs.getString(PREF_KEYS.themeMode)).toBe("dark");
  });

  test("takes no network dependency, so server follows, sources and blocks cannot be touched", () => {
    // §13.3 / §18.3 「reset algorithm 不取消 server subscriptions／blocks」:
    // the function's only inputs are local stores. A reset that wanted to reach
    // the server would need a client here — and this literal stops compiling
    // the moment a dependency is added to the type, which is the review prompt.
    const dependencies: Record<
      keyof Parameters<typeof resetLocalAlgorithm>[1],
      "local"
    > = {
      cache: "local",
      db: "local",
      defaultCupName: "local",
      newCupId: "local",
      now: "local",
      prefs: "local",
      viewport: "local",
    };
    expect(Object.values(dependencies).every((kind) => kind === "local")).toBe(true);
  });
});
