// The local info inbox (§15.2), as rows.
//
// Deciding *what* becomes an item is `libs/inbox/generate.ts`; this file only
// stores and reads them. Everything here is profile-scoped and nothing here
// talks to the network — the inbox is the one notification record §15.2 calls
// authoritative, and it is authoritative because it never left the device.

import { PostSchema, type Post } from "@repo/core";
import * as v from "valibot";
import type { AlgorithmDatabase } from "./types";

/** One subscribed topping that produced an item, as it was named at the time. */
export interface InboxMatch {
  cupId: string;
  toppingId: string;
  label: string;
}

export interface InboxItem {
  postId: string;
  /**
   * The post as it was when the item was made. `null` when the stored snapshot
   * is missing or no longer parses — the screen says the post is unavailable
   * and removes the row rather than drawing a half-shaped card.
   */
  post: Post | null;
  cupIds: string[];
  primaryCupId: string;
  matched: InboxMatch[];
  createdAt: number;
  readAt: number | null;
}

export interface NewInboxItem {
  post: Post;
  cupIds: readonly string[];
  primaryCupId: string;
  matched: readonly InboxMatch[];
  createdAt: number;
}

const InboxMatchesSchema = v.array(
  v.object({ cupId: v.string(), toppingId: v.string(), label: v.string() }),
);
const CupIdsSchema = v.array(v.string());

interface InboxRow {
  post_id: string;
  cup_ids: string;
  primary_cup_id: string;
  created_at: number;
  read_at: number | null;
  body: string | null;
  matched: string | null;
}

const COLUMNS =
  "post_id, cup_ids, primary_cup_id, created_at, read_at, body, matched";

/**
 * Insert new items; an item for a post this profile already has is ignored.
 *
 * `DO NOTHING` rather than an update is §15.2's 「同一 post 在同一裝置只產生一個
 * item」: a post that matches again tomorrow is not news, and bumping its
 * timestamp would make it read as unread twice.
 */
export async function insertInboxItems(
  db: AlgorithmDatabase,
  profileKey: string,
  items: readonly NewInboxItem[],
): Promise<number> {
  return (await insertInboxItemsReturning(db, profileKey, items)).length;
}

/**
 * `insertInboxItems`, answering *which* items were new. A background wake
 * needs the item itself — its post and matched toppings are the alert's
 * content — and only an item this call actually created may become one: a
 * post that already had an item is not news (§15.2, A13).
 */
export async function insertInboxItemsReturning(
  db: AlgorithmDatabase,
  profileKey: string,
  items: readonly NewInboxItem[],
): Promise<NewInboxItem[]> {
  const inserted: NewInboxItem[] = [];
  for (const item of items) {
    const result = await db.runAsync(
      `INSERT INTO inbox_items
         (profile_key, post_id, cup_ids, primary_cup_id, created_at, read_at,
          author_id, body, matched)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
       ON CONFLICT (profile_key, post_id) DO NOTHING`,
      [
        profileKey,
        item.post.id,
        JSON.stringify(item.cupIds),
        item.primaryCupId,
        item.createdAt,
        item.post.author.id,
        JSON.stringify(item.post),
        JSON.stringify(item.matched),
      ],
    );
    if (result.changes > 0) inserted.push(item);
  }
  return inserted;
}

/** Newest first. Bounded by retention (100) anyway; `limit` is for callers that want fewer. */
export async function readInboxItems(
  db: AlgorithmDatabase,
  profileKey: string,
  limit = 100,
): Promise<InboxItem[]> {
  const rows = await db.getAllAsync<InboxRow>(
    `SELECT ${COLUMNS} FROM inbox_items
     WHERE profile_key = ?
     ORDER BY created_at DESC, post_id ASC
     LIMIT ?`,
    [profileKey, limit],
  );
  return rows.map(toItem);
}

export async function readInboxItem(
  db: AlgorithmDatabase,
  profileKey: string,
  postId: string,
): Promise<InboxItem | null> {
  const row = await db.getFirstAsync<InboxRow>(
    `SELECT ${COLUMNS} FROM inbox_items WHERE profile_key = ? AND post_id = ?`,
    [profileKey, postId],
  );
  return row ? toItem(row) : null;
}

/** Every post id this profile has an item for — the generator's de-dupe set. */
export async function readInboxPostIds(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ post_id: string }>(
    "SELECT post_id FROM inbox_items WHERE profile_key = ?",
    [profileKey],
  );
  return new Set(rows.map((row) => row.post_id));
}

/**
 * The newest item each cup took part in since `since` — the input to §15.2's
 * 「每杯每 6 小時最多產生一個 inbox item」.
 *
 * Parsed in JS rather than matched with `LIKE` on the JSON: cup ids are ours,
 * but `_` is a LIKE wildcard and a rate limit that is right "almost always" is
 * one that occasionally lets two through.
 */
export async function readLatestInboxAtByCup(
  db: AlgorithmDatabase,
  profileKey: string,
  since: number,
): Promise<Map<string, number>> {
  const rows = await db.getAllAsync<{ cup_ids: string; created_at: number }>(
    `SELECT cup_ids, created_at FROM inbox_items
     WHERE profile_key = ? AND created_at >= ?`,
    [profileKey, since],
  );
  const latest = new Map<string, number>();
  for (const row of rows) {
    for (const cupId of parseCupIds(row.cup_ids)) {
      latest.set(cupId, Math.max(latest.get(cupId) ?? 0, row.created_at));
    }
  }
  return latest;
}

export async function countUnreadInbox(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM inbox_items
     WHERE profile_key = ? AND read_at IS NULL`,
    [profileKey],
  );
  return row?.count ?? 0;
}

export async function markInboxRead(
  db: AlgorithmDatabase,
  profileKey: string,
  postId: string,
  now: number,
): Promise<void> {
  await db.runAsync(
    `UPDATE inbox_items SET read_at = ?
     WHERE profile_key = ? AND post_id = ? AND read_at IS NULL`,
    [now, profileKey, postId],
  );
}

export async function markAllInboxRead(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number,
): Promise<void> {
  await db.runAsync(
    `UPDATE inbox_items SET read_at = ?
     WHERE profile_key = ? AND read_at IS NULL`,
    [now, profileKey],
  );
}

export async function removeInboxItem(
  db: AlgorithmDatabase,
  profileKey: string,
  postId: string,
): Promise<void> {
  await db.runAsync(
    "DELETE FROM inbox_items WHERE profile_key = ? AND post_id = ?",
    [profileKey, postId],
  );
}

function toItem(row: InboxRow): InboxItem {
  return {
    postId: row.post_id,
    post: parse(PostSchema, row.body),
    cupIds: parseCupIds(row.cup_ids),
    primaryCupId: row.primary_cup_id,
    matched: parse(InboxMatchesSchema, row.matched) ?? [],
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

function parseCupIds(raw: string): string[] {
  return parse(CupIdsSchema, raw) ?? [];
}

function parse<TSchema extends v.GenericSchema>(
  schema: TSchema,
  raw: string | null,
): v.InferOutput<TSchema> | null {
  if (raw === null) return null;
  try {
    const parsed = v.safeParse(schema, JSON.parse(raw));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}
