// The inbox rows: once per post, withdrawals reach items whose candidate aged
// out, unread counting, and the column backfill for older database files.

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  countUnreadInbox,
  insertInboxItems,
  markAllInboxRead,
  markInboxRead,
  readInboxItem,
  readInboxItems,
  readLatestInboxAtByCup,
} from "./inbox";
import { removeAuthors, removePosts } from "./reservoir";
import { applySchema } from "./schema";
import { adaptBunSqlite, createTestDatabase, makePost } from "./test-helpers";

const A = "account:u_a";
const B = "account:u_b";
const NOW = 1_800_000_000_000;

function item(postId: string, overrides: { authorId?: string; cupIds?: string[]; at?: number } = {}) {
  return {
    cupIds: overrides.cupIds ?? ["cup_daily"],
    createdAt: overrides.at ?? NOW,
    matched: [{ cupId: "cup_daily", label: "咖啡", toppingId: "coffee" }],
    post: makePost({
      author: { handle: "水豚", id: overrides.authorId ?? "u_author" },
      id: postId,
    }),
    primaryCupId: (overrides.cupIds ?? ["cup_daily"])[0]!,
  };
}

describe("inbox items", () => {
  test("one item per post per device: a second match is ignored, not re-dated", async () => {
    const db = await createTestDatabase();

    expect(await insertInboxItems(db, A, [item("p1")])).toBe(1);
    expect(await insertInboxItems(db, A, [item("p1", { at: NOW + 5 })])).toBe(0);

    const items = await readInboxItems(db, A);
    expect(items).toHaveLength(1);
    expect(items[0]?.createdAt).toBe(NOW);
    expect(items[0]?.post?.id).toBe("p1");
    expect(items[0]?.matched).toEqual([
      { cupId: "cup_daily", label: "咖啡", toppingId: "coffee" },
    ]);
    expect(await readInboxItems(db, B)).toEqual([]);
  });

  test("counts unread per profile and marks read", async () => {
    const db = await createTestDatabase();
    await insertInboxItems(db, A, [item("p1"), item("p2"), item("p3")]);
    await insertInboxItems(db, B, [item("p1")]);

    expect(await countUnreadInbox(db, A)).toBe(3);
    await markInboxRead(db, A, "p2", NOW + 1);
    expect(await countUnreadInbox(db, A)).toBe(2);
    expect((await readInboxItem(db, A, "p2"))?.readAt).toBe(NOW + 1);

    await markAllInboxRead(db, A, NOW + 2);
    expect(await countUnreadInbox(db, A)).toBe(0);
    expect(await countUnreadInbox(db, B)).toBe(1);
  });

  test("a block reaches an item whose candidate has already aged out", async () => {
    const db = await createTestDatabase();
    // No candidate row at all: the reservoir forgot it after 48 hours, the
    // inbox keeps it for 30 days.
    await insertInboxItems(db, A, [
      item("p_loud", { authorId: "u_loud" }),
      item("p_kind", { authorId: "u_kind" }),
    ]);

    await removeAuthors(db, A, ["u_loud"]);

    expect((await readInboxItems(db, A)).map((row) => row.postId)).toEqual(["p_kind"]);
  });

  test("a withdrawn post leaves the inbox (§6.3)", async () => {
    const db = await createTestDatabase();
    await insertInboxItems(db, A, [item("p_hidden"), item("p_kept")]);

    await removePosts(db, A, ["p_hidden"]);

    expect(await readInboxItem(db, A, "p_hidden")).toBeNull();
    expect(await readInboxItem(db, A, "p_kept")).not.toBeNull();
  });

  test("reads each cup's latest participation for the six-hour limit", async () => {
    const db = await createTestDatabase();
    await insertInboxItems(db, A, [
      item("p1", { at: NOW - 10, cupIds: ["cup_a", "cup_b"] }),
      item("p2", { at: NOW - 5, cupIds: ["cup_b"] }),
      item("p3", { at: NOW - 100, cupIds: ["cup_c"] }),
    ]);

    const latest = await readLatestInboxAtByCup(db, A, NOW - 50);

    expect(Object.fromEntries(latest)).toEqual({ cup_a: NOW - 10, cup_b: NOW - 5 });
  });

  test("an unparseable snapshot reads as unavailable rather than half a post", async () => {
    const db = await createTestDatabase();
    await db.runAsync(
      `INSERT INTO inbox_items
         (profile_key, post_id, cup_ids, primary_cup_id, created_at, body)
       VALUES (?, 'p_broken', '["cup"]', 'cup', 1, '{"id":')`,
      [A],
    );

    expect((await readInboxItem(db, A, "p_broken"))?.post).toBeNull();
  });
});

describe("inbox_items column backfill", () => {
  test("adds the snapshot columns to a file created before they existed", async () => {
    const raw = new Database(":memory:");
    raw.exec(`CREATE TABLE inbox_items (
      profile_key TEXT NOT NULL, post_id TEXT NOT NULL, cup_ids TEXT NOT NULL,
      primary_cup_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER,
      PRIMARY KEY (profile_key, post_id))`);
    raw.exec(`INSERT INTO inbox_items VALUES ('${A}', 'old', '["cup"]', 'cup', 1, NULL)`);
    const db = adaptBunSqlite(raw);

    await applySchema(db);
    await applySchema(db);

    const columns = await db.getAllAsync<{ name: string }>("PRAGMA table_info(inbox_items)");
    expect(columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(["author_id", "body", "matched"]),
    );
    const old = await readInboxItem(db, A, "old");
    expect(old?.post).toBeNull();
    expect(old?.matched).toEqual([]);
  });
});

describe("readKnownAuthorHandles", () => {
  test("names an author only from a copy this device holds", async () => {
    const { readKnownAuthorHandles } = await import("./author-handles");
    const db = await createTestDatabase();
    await insertInboxItems(db, A, [item("p1", { authorId: "u_known" })]);

    const handles = await readKnownAuthorHandles(db, A, ["u_known", "u_stranger"]);

    expect(Object.fromEntries(handles)).toEqual({ u_known: "水豚" });
    expect((await readKnownAuthorHandles(db, B, ["u_known"])).size).toBe(0);
  });
});
