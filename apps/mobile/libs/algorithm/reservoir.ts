// The candidate reservoir: what a sync writes, and what the ranker reads.
//
// One reservoir per profile, shared by every cup (§6.1). Cups differ only in
// what they have already shown, which is why `cup_history` is the only per-cup
// table and why deleting a cup cannot take candidates or embeddings with it.
//
// Nothing here ranks, filters or scores. It stores what the server supplied and
// hands it back; the recipe never reaches this layer, and never reaches the
// network either — which is the same fact seen from two sides.

import {
  CANDIDATE_LANES,
  DeliveryReasonSchema,
  PostSchema,
  type Candidate,
  type CandidateLane,
  type DeliveryReason,
  type Post,
  type PostCategory,
} from "@repo/core";
import * as v from "valibot";
import { ALGORITHM_TABLES } from "./schema";
import type {
  AlgorithmDatabase,
  CursorAdvance,
  CursorStream,
  ReservoirCursors,
  ReservoirEntry,
  SqlBindValue,
  SyncCommit,
} from "./types";
import { CURSOR_STREAMS } from "./types";

/**
 * Ids per `IN (...)`.
 *
 * Well under SQLite's default 999-variable ceiling, and invalidation lists are
 * capped at 200 upstream anyway — this only matters for the local callers
 * (`removePosts` after a bulk hide) that have no such cap.
 */
const ID_CHUNK = 100;

/**
 * The identity of a delivery reason, as a key.
 *
 * Re-delivery down the same lane has to update the row rather than add another,
 * or a post that keeps arriving from one subscribed source accumulates one
 * identical reason per sync. Two *different* sources stay two rows — that is
 * the case §5.3 exists for.
 */
export function deliveryReasonKey(reason: DeliveryReason): string {
  switch (reason.kind) {
    case "following":
      return `${viaPrefix(reason.via)}following:${reason.label}`;
    case "subscribed_source":
      return `${viaPrefix(reason.via)}subscribed_source:${reason.sourceId}`;
    case "explore":
      return "explore";
  }
}

/**
 * Device-fetched supply keys under `device:`, so it groups under no lane in
 * `countLaneInventory` — see `DeliveryReasonSchema` for why the server's `need`
 * must not see it.
 */
function viaPrefix(via: "device" | undefined): string {
  return via === "device" ? "device:" : "";
}

/**
 * Everything one successful sync writes, in one transaction (§6.3).
 *
 * Order is invalidations, then merge, then cursors — and the merge is filtered
 * by the invalidations rather than merely sequenced after them. A response that
 * both delivers a post and withdraws it is inconsistent on the server's side;
 * applying it in literal order would delete the local copy and then insert a
 * fresh one, which is the one outcome that leaves the device showing something
 * the server has already taken down.
 *
 * The cursors go last because they are the receipt. If anything above them
 * fails the whole transaction rolls back and the same sync is retried against
 * the old cursors — an extra round trip, never a hole.
 */
export async function commitSync(
  db: AlgorithmDatabase,
  profileKey: string,
  commit: SyncCommit,
  shouldCommit: () => boolean = () => true,
): Promise<void> {
  const { candidates, cursors, invalidations, receivedAt } = commit;
  const withdrawnPosts = new Set(invalidations.postIds);
  const withdrawnAuthors = new Set(invalidations.authorIds);
  const admissible = candidates.filter(
    (candidate) =>
      !withdrawnPosts.has(candidate.post.id) &&
      !withdrawnAuthors.has(candidate.post.author.id),
  );

  await db.withTransactionAsync(async () => {
    assertCommitCurrent(shouldCommit);
    if (invalidations.resetReservoir) {
      // §5.3: when the flag is set the two lists are advisory and incomplete,
      // so there is nothing to apply — the reset supersedes them. Seeding then
      // happens from this same response, below.
      await resetReservoir(db, profileKey);
    } else {
      await removePosts(db, profileKey, invalidations.postIds);
      await removeAuthors(db, profileKey, invalidations.authorIds);
    }

    assertCommitCurrent(shouldCommit);
    await mergeCandidates(db, profileKey, admissible, receivedAt);
    assertCommitCurrent(shouldCommit);
    await writeCursors(db, profileKey, cursors, receivedAt);
    assertCommitCurrent(shouldCommit);
  });
}

class StaleCommitError extends Error {
  constructor() {
    super("Candidate commit became stale before its transaction completed");
    this.name = "StaleCommitError";
  }
}

function assertCommitCurrent(shouldCommit: () => boolean): void {
  if (!shouldCommit()) throw new StaleCommitError();
}

/**
 * Insert bodies and reasons, de-duplicated by post id.
 *
 * Does **not** open a transaction: `commitSync()` is the atomic unit, and a
 * nested one would either be ignored or commit the merge on its own. Call this
 * directly only when there is nothing to be atomic with.
 *
 * `received_at` is never refreshed on re-delivery. It is the retention clock,
 * and a post that keeps being re-supplied would otherwise never age out.
 */
export async function mergeCandidates(
  db: AlgorithmDatabase,
  profileKey: string,
  candidates: readonly Candidate[],
  receivedAt: number,
): Promise<void> {
  for (const candidate of candidates) {
    const { post } = candidate;
    await db.runAsync(INSERT_CANDIDATE, [
      profileKey,
      post.id,
      post.author.id,
      JSON.stringify(post),
      post.createdAt,
      receivedAt,
    ]);

    for (const reason of candidate.deliveryReasons) {
      await db.runAsync(INSERT_REASON, [
        profileKey,
        post.id,
        deliveryReasonKey(reason),
        JSON.stringify(reason),
      ]);
    }
  }
}

/**
 * Persist a locally edited candidate body for one profile.
 *
 * This is intentionally a single candidate-row update: `received_at` remains
 * the original retention clock, and delivery reasons remain the server's
 * supply record in `candidate_reasons`.
 */
export async function updateCandidatePost(
  db: AlgorithmDatabase,
  profileKey: string,
  post: Post,
): Promise<void> {
  const parsed = v.safeParse(PostSchema, post);
  if (!parsed.success)
    throw new TypeError("Cannot persist invalid candidate post");

  await db.runAsync(UPDATE_CANDIDATE_POST, [
    parsed.output.author.id,
    JSON.stringify(parsed.output),
    parsed.output.createdAt,
    profileKey,
    parsed.output.id,
  ]);
}

const INSERT_CANDIDATE = `
  INSERT INTO candidates (profile_key, post_id, author_id, body, created_at, received_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (profile_key, post_id) DO UPDATE SET
    author_id = excluded.author_id,
    body = excluded.body,
    created_at = excluded.created_at
`;

const UPDATE_CANDIDATE_POST = `
  UPDATE candidates
  SET author_id = ?, body = ?, created_at = ?
  WHERE profile_key = ? AND post_id = ?
`;

const INSERT_REASON = `
  INSERT INTO candidate_reasons (profile_key, post_id, reason_key, reason)
  VALUES (?, ?, ?, ?)
  ON CONFLICT (profile_key, post_id, reason_key) DO UPDATE SET reason = excluded.reason
`;

/**
 * Throw the whole reservoir away (§6.3, `resetReservoir: true`).
 *
 * Candidates, their reasons, embeddings and every cup's ranked history — but
 * **not** the cursors, which the same response is about to overwrite, and not
 * the cups, toppings or avoids, which the user declared and the server has no
 * opinion about.
 *
 * The viewport (MMKV) is the caller's job: it is a different store, cannot join
 * this transaction, and re-drawing frame 1 is a UI decision.
 */
export async function resetReservoir(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<void> {
  for (const table of [
    "candidate_reasons",
    "candidates",
    "cup_history",
    "post_embeddings",
    "rule_embeddings",
  ]) {
    await db.runAsync(`DELETE FROM ${table} WHERE profile_key = ?`, [
      profileKey,
    ]);
  }
}

export interface ReadCandidatesOptions {
  cupId: string;
  /** How far back arrival may be. 48 hours is the §6.1 primary control. */
  windowMs: number;
  limit: number;
  /** Skip the freshest rows while scanning past locally filtered candidates. */
  offset?: number;
  /** Injected so a test is not at the mercy of the wall clock. */
  now?: number;
}

/**
 * The ranker's input: fresh candidates this cup has not spent yet.
 *
 * Two statements, never one per row. The bodies come back first because the
 * `LIMIT` has to apply to posts rather than to post-reason pairs, and then the
 * reasons for exactly those ids — a join with a limit would silently drop the
 * second reason off whichever post landed on the boundary.
 *
 * The window is on **arrival**, not on the post's own timestamp. A supply lane
 * can and does reach back further than 48 hours — that is what `coveredSince`
 * reports — and gating on `created_at` would quietly discard supply the server
 * chose to send. `created_at` gets its own, wider bound in `retention.ts`.
 *
 * Ordering is freshest-first with an id tiebreak so the same reservoir yields
 * the same slice twice (§18.1's reproducibility requirement starts here).
 * Whatever the ranker then does with the order is its business.
 */
export async function readCandidates(
  db: AlgorithmDatabase,
  profileKey: string,
  options: ReadCandidatesOptions,
): Promise<ReservoirEntry[]> {
  const { cupId, limit, windowMs } = options;
  if (limit <= 0) return [];
  const now = options.now ?? Date.now();
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));

  const rows = await db.getAllAsync<CandidateRow>(SELECT_FRESH_CANDIDATES, [
    profileKey,
    now - windowMs,
    cupId,
    limit,
    offset,
  ]);

  const entries: ReservoirEntry[] = [];
  const byId = new Map<string, ReservoirEntry>();
  for (const row of rows) {
    const post = parsePost(row.body);
    // A body we cannot parse is a row written by a build that is no longer
    // running, or a truncated write. Dropping it is the honest read; rendering
    // a half-shaped post is not, and neither is throwing and taking the whole
    // feed down with it. Retention collects it later.
    if (!post) continue;
    const entry: ReservoirEntry = {
      post,
      deliveryReasons: [],
      receivedAt: row.received_at,
    };
    entries.push(entry);
    byId.set(row.post_id, entry);
  }
  if (entries.length === 0) return entries;

  for (const chunk of chunked([...byId.keys()])) {
    const reasons = await db.getAllAsync<ReasonRow>(
      selectReasons(chunk.length),
      [profileKey, ...chunk],
    );
    for (const row of reasons) {
      const reason = parseReason(row.reason);
      if (!reason) continue;
      byId.get(row.post_id)?.deliveryReasons.push(reason);
    }
  }

  // A candidate without a valid delivery reason is not a candidate we can
  // honestly rank: it could be an Explore post, but we no longer know that.
  // Dropping it also prevents sweetness=0 from treating a corrupted reason row
  // as if the post were not pure Explore.
  return entries.filter((entry) => entry.deliveryReasons.length > 0);
}

/**
 * The newest posts in this profile's reservoir, whatever lane or cup — for
 * the things the phone can now answer by itself (the local topic directory).
 */
export async function readRecentPosts(
  db: AlgorithmDatabase,
  profileKey: string,
  limit = 500,
): Promise<Post[]> {
  if (limit <= 0) return [];
  const rows = await db.getAllAsync<{ body: string }>(
    `SELECT body FROM candidates WHERE profile_key = ?
      ORDER BY created_at DESC, post_id ASC LIMIT ?`,
    [profileKey, limit],
  );
  return rows.flatMap((row) => {
    const post = parsePost(row.body);
    return post ? [post] : [];
  });
}

/**
 * Search this profile's reservoir — §10.2 step 1, zero requests.
 *
 * `LIKE` narrows on the stored body; the match is then confirmed on the fields
 * a person can actually see (the cooled text, the original, the author, the
 * topics), so a query that only hits a JSON key such as `text` finds nothing.
 * `%` and `_` are what the person typed, never wildcards — same rule as the
 * server's search.
 */
export async function searchReservoir(
  db: AlgorithmDatabase,
  profileKey: string,
  query: string,
  limit = 30,
): Promise<Post[]> {
  const needle = query.trim();
  if (!needle || limit <= 0) return [];
  const escaped = needle.replace(/[\\%_]/g, (char) => `\\${char}`);
  const rows = await db.getAllAsync<{ body: string }>(
    `SELECT body FROM candidates
      WHERE profile_key = ? AND body LIKE ? ESCAPE '\\'
      ORDER BY created_at DESC, post_id ASC
      LIMIT ?`,
    [profileKey, `%${escaped}%`, limit * 4],
  );
  const folded = needle.toLocaleLowerCase();
  const found: Post[] = [];
  for (const row of rows) {
    const post = parsePost(row.body);
    if (!post) continue;
    const visible = [
      post.text,
      post.originalText ?? "",
      post.author.handle,
      post.remote?.displayName ?? "",
      ...post.topics,
    ]
      .join("\n")
      .toLocaleLowerCase();
    if (visible.includes(folded)) found.push(post);
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * How much unspent inventory this cup has — the low-water number §6.2 reads.
 *
 * **Counted raw**, before any hard filtering: no avoid rules, no semantic
 * filtering, no recipe of any kind. §6.2 and §21.2-15 are explicit that the
 * threshold must sit *before* those, because a count taken afterwards would
 * make the *timing* of network requests a function of how much the user's
 * avoid rules remove. That is the recipe leaving the device through the one
 * channel §4.1 cannot close, and it leaves it whether or not anybody meant it
 * to. The cost is stated in the spec and accepted: someone whose avoids remove
 * nine tenths of their supply does not get extra syncs, they get
 * 「這杯今天比較淡」.
 *
 * Shown *and* dismissed are both excluded, though §6.2 only names 「尚未
 * shown」. Both are consumed inventory — `readCandidates` will not return
 * either — so counting a dismissed post as available would make this number
 * describe something the ranker cannot use. It is not a filter: it is the same
 * exclusion the read applies, which is what makes the count mean anything.
 */
export async function countFreshCandidates(
  db: AlgorithmDatabase,
  profileKey: string,
  cupId: string,
  windowMs: number,
  now: number = Date.now(),
): Promise<number> {
  const row = await db.getFirstAsync<CountRow>(COUNT_FRESH_CANDIDATES, [
    profileKey,
    now - windowMs,
    cupId,
  ]);
  return row?.count ?? 0;
}

/**
 * The same unspent inventory, split by the lane that delivered it — the three
 * numbers `need` is built from (§5.2, §6.2).
 *
 * **Counted raw**, for the reason `countFreshCandidates` gives above and one
 * more that is specific to this number: `need` is the only part of the request
 * that varies, so if it were measured *after* avoid rules and semantic
 * filtering, then the size and the timing of every request would track how much
 * this person's recipe removes. §21.2-15 is the decision; §4.1 is the promise it
 * keeps. The count therefore shares `FRESH_CANDIDATE_PREDICATE` with the read
 * and with `countFreshCandidates` — not by convention but by textual reuse, so
 * the three cannot drift into meaning different things.
 *
 * A post delivered on two lanes counts once in each: both lanes really did
 * supply it, and a lane whose supply is being consumed by another lane's
 * duplicate is not short. Within one lane it counts once however many sources
 * carried it — two coffee tags on one post is one post.
 *
 * One statement, grouped in SQLite, rather than three counts or a scan in JS:
 * this runs on every sync, before the network, and the reservoir can hold 2000
 * rows.
 *
 * Reason kinds are mapped to lanes here (`following` → Following,
 * `subscribed_source` → Channels, `explore` → Explore) from the `reason_key`
 * prefix that `deliveryReasonKey()` writes. A key this build does not recognise
 * groups under `NULL` and is dropped rather than being assigned to a lane —
 * inventing supply for a lane is how a lane stops asking for what it needs.
 */
export async function countLaneInventory(
  db: AlgorithmDatabase,
  profileKey: string,
  cupId: string,
  windowMs: number,
  now: number = Date.now(),
): Promise<Record<CandidateLane, number>> {
  const rows = await db.getAllAsync<LaneCountRow>(COUNT_LANE_INVENTORY, [
    profileKey,
    now - windowMs,
    cupId,
  ]);

  const inventory: Record<CandidateLane, number> = {
    channels: 0,
    explore: 0,
    following: 0,
  };
  for (const row of rows) {
    if (row.lane !== null && isLane(row.lane)) inventory[row.lane] = row.count;
  }
  return inventory;
}

/**
 * The newest post ids this profile holds — the request's `exclude` list.
 *
 * **Bandwidth, not correctness** (§5.2). Repeats are prevented by the lane
 * cursors and by merging on post id; seeing a post twice means `exclude` did
 * not reach that far, which is expected. So `limit` is a cap to stay under, not
 * a budget to fill: sending the whole reservoir would tell the server exactly
 * what this device is holding, which is the thing §4.1 exists to prevent.
 * Nobody should later "fix" a duplicate by raising it.
 *
 * Newest first, because a sync starts at the top of each lane and the overlap
 * is therefore with the newest ids. Not scoped to a cup: this says what the
 * device *has*, and the reservoir is shared by every cup (§6.1).
 */
export async function readRecentPostIds(
  db: AlgorithmDatabase,
  profileKey: string,
  options: { limit: number; now?: number; windowMs: number },
): Promise<string[]> {
  const { limit, windowMs } = options;
  if (limit <= 0) return [];
  const now = options.now ?? Date.now();

  const rows = await db.getAllAsync<{ post_id: string }>(
    SELECT_RECENT_POST_IDS,
    [profileKey, now - windowMs, limit],
  );
  return rows.map((row) => row.post_id);
}

const FRESH_CANDIDATE_PREDICATE = `
  WHERE c.profile_key = ?
    AND c.received_at >= ?
    AND NOT EXISTS (
      SELECT 1 FROM cup_history h
      WHERE h.profile_key = c.profile_key AND h.cup_id = ? AND h.post_id = c.post_id
    )
`;

const SELECT_FRESH_CANDIDATES = `
  SELECT c.post_id, c.body, c.received_at
  FROM candidates c
  ${FRESH_CANDIDATE_PREDICATE}
  ORDER BY c.created_at DESC, c.post_id ASC
  LIMIT ? OFFSET ?
`;

const COUNT_FRESH_CANDIDATES = `
  SELECT COUNT(*) AS count
  FROM candidates c
  ${FRESH_CANDIDATE_PREDICATE}
`;

const COUNT_LANE_INVENTORY = `
  SELECT CASE
    WHEN r.reason_key LIKE 'following:%' THEN 'following'
    WHEN r.reason_key LIKE 'subscribed_source:%' THEN 'channels'
    WHEN r.reason_key = 'explore' THEN 'explore'
    ELSE NULL
  END AS lane,
  COUNT(DISTINCT c.post_id) AS count
  FROM candidates c
  JOIN candidate_reasons r
    ON r.profile_key = c.profile_key AND r.post_id = c.post_id
  ${FRESH_CANDIDATE_PREDICATE}
  GROUP BY lane
`;

const SELECT_RECENT_POST_IDS = `
  SELECT post_id
  FROM candidates
  WHERE profile_key = ? AND received_at >= ?
  ORDER BY received_at DESC, post_id ASC
  LIMIT ?
`;

function selectReasons(count: number): string {
  return `
    SELECT post_id, reason
    FROM candidate_reasons
    WHERE profile_key = ? AND post_id IN (${placeholders(count)})
  `;
}

/**
 * Record that this cup put these posts on screen.
 *
 * `DO NOTHING` on conflict: §8.5 says shown history does not rewind, so the
 * first sighting keeps its timestamp, and a post already marked `dismissed`
 * does not get quietly promoted back to `shown` by appearing in a stale batch.
 */
export async function markShown(
  db: AlgorithmDatabase,
  profileKey: string,
  cupId: string,
  postIds: readonly string[],
  at: number = Date.now(),
): Promise<void> {
  for (const postId of postIds) {
    await db.runAsync(INSERT_SHOWN, [profileKey, cupId, postId, at]);
  }
}

/** 「少一點」 and friends. Overwrites `shown`, because dismissal is the later fact. */
export async function markDismissed(
  db: AlgorithmDatabase,
  profileKey: string,
  cupId: string,
  postIds: readonly string[],
  at: number = Date.now(),
): Promise<void> {
  for (const postId of postIds) {
    await db.runAsync(INSERT_DISMISSED, [profileKey, cupId, postId, at]);
  }
}

const INSERT_SHOWN = `
  INSERT INTO cup_history (profile_key, cup_id, post_id, state, at)
  VALUES (?, ?, ?, 'shown', ?)
  ON CONFLICT (profile_key, cup_id, post_id) DO NOTHING
`;

const INSERT_DISMISSED = `
  INSERT INTO cup_history (profile_key, cup_id, post_id, state, at)
  VALUES (?, ?, ?, 'dismissed', ?)
  ON CONFLICT (profile_key, cup_id, post_id) DO UPDATE SET
    state = 'dismissed',
    at = excluded.at
`;

/** Where each lane, and the policy stream, left off. Never-synced streams read as empty. */
export async function readCursors(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<ReservoirCursors> {
  const rows = await db.getAllAsync<CursorRow>(
    `SELECT lane, cursor, exhausted, covered_since, updated_at
     FROM lane_cursors WHERE profile_key = ?`,
    [profileKey],
  );

  const cursors = {} as ReservoirCursors;
  for (const stream of CURSOR_STREAMS) {
    cursors[stream] = {
      cursor: null,
      coveredSince: null,
      exhausted: false,
      updatedAt: 0,
    };
  }
  for (const row of rows) {
    if (!isCursorStream(row.lane)) continue;
    cursors[row.lane] = {
      cursor: row.cursor,
      coveredSince: row.covered_since,
      exhausted: row.exhausted === 1,
      updatedAt: row.updated_at,
    };
  }
  return cursors;
}

/**
 * Store the positions a response came back with.
 *
 * Written verbatim. §6.3's 「不把舊 cursor 倒退」 is a rule about what the sync
 * engine *sends* — cursors are opaque, so this layer has nothing to compare and
 * would be inventing an ordering if it tried.
 *
 * `policy` gets no exhaustion or coverage because it is not a lane: there is no
 * supply to run out of and no window to have reached the edge of.
 */
export async function writeCursors(
  db: AlgorithmDatabase,
  profileKey: string,
  advance: CursorAdvance,
  updatedAt: number = Date.now(),
): Promise<void> {
  const { cursor, coveredSince, exhausted } = advance;
  for (const lane of ["following", "channels", "explore"] as const) {
    await db.runAsync(UPSERT_CURSOR, [
      profileKey,
      lane,
      cursor[lane],
      exhausted[lane] ? 1 : 0,
      coveredSince[lane],
      updatedAt,
    ]);
  }
  await db.runAsync(UPSERT_CURSOR, [
    profileKey,
    "policy",
    cursor.policy,
    0,
    null,
    updatedAt,
  ]);
}

const UPSERT_CURSOR = `
  INSERT INTO lane_cursors (profile_key, lane, cursor, exhausted, covered_since, updated_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (profile_key, lane) DO UPDATE SET
    cursor = excluded.cursor,
    exhausted = excluded.exhausted,
    covered_since = excluded.covered_since,
    updated_at = excluded.updated_at
`;

/**
 * Withdraw posts — hidden, deleted, reported, or blocked by this reader.
 *
 * Reaches the inbox too (§6.3): an inbox item deep-linking to a post that is
 * gone is a notification about nothing. History rows for withdrawn posts go as
 * well; they exist to stop a candidate being shown twice and there is no
 * candidate left to stop.
 */
export async function removePosts(
  db: AlgorithmDatabase,
  profileKey: string,
  postIds: readonly string[],
): Promise<void> {
  for (const chunk of chunked(postIds)) {
    const params: SqlBindValue[] = [profileKey, ...chunk];
    for (const table of [...POST_KEYED_TABLES, "candidates"]) {
      await db.runAsync(
        `DELETE FROM ${table} WHERE profile_key = ? AND post_id IN (${placeholders(chunk.length)})`,
        params,
      );
    }
  }
}

/**
 * Withdraw everything by these authors.
 *
 * `candidates` is deleted last, because it is the only place the author of a
 * stored post is recorded — dropping it first would leave the reasons, history,
 * embeddings and inbox rows with nothing left to identify them by.
 */
export async function removeAuthors(
  db: AlgorithmDatabase,
  profileKey: string,
  authorIds: readonly string[],
): Promise<void> {
  for (const chunk of chunked(authorIds)) {
    const inAuthors = `
      SELECT post_id FROM candidates
      WHERE profile_key = ? AND author_id IN (${placeholders(chunk.length)})
    `;
    const params: SqlBindValue[] = [profileKey, profileKey, ...chunk];
    for (const table of POST_KEYED_TABLES) {
      await db.runAsync(
        `DELETE FROM ${table} WHERE profile_key = ? AND post_id IN (${inAuthors})`,
        params,
      );
    }
    // An inbox item outlives its candidate by weeks (§13.2), so the lookup
    // through `candidates` above cannot find most of them. The item carries
    // its own author for exactly this statement.
    await db.runAsync(
      `DELETE FROM inbox_items
       WHERE profile_key = ? AND author_id IN (${placeholders(chunk.length)})`,
      [profileKey, ...chunk],
    );
    await db.runAsync(
      `DELETE FROM candidates
       WHERE profile_key = ? AND author_id IN (${placeholders(chunk.length)})`,
      [profileKey, ...chunk],
    );
  }
}

/** Everything keyed by post id — i.e. everything but `candidates` itself. */
const POST_KEYED_TABLES = ALGORITHM_TABLES.filter(
  (table) =>
    table !== "candidates" &&
    table !== "lane_cursors" &&
    table !== "info_subscriptions" &&
    table !== "rule_embeddings" &&
    table !== "declined_suggestions" &&
    // Not keyed by post, or keyed by post on purpose and kept on withdrawal —
    // see `device_imports` in schema.ts.
    table !== "device_source_state" &&
    table !== "device_imports",
);

interface CandidateRow {
  body: string;
  post_id: string;
  received_at: number;
}

interface ReasonRow {
  post_id: string;
  reason: string;
}

interface CountRow {
  count: number;
}

interface LaneCountRow {
  count: number;
  lane: string | null;
}

interface CursorRow {
  covered_since: number | null;
  cursor: string | null;
  exhausted: number;
  lane: string;
  updated_at: number;
}

function parsePost(body: string): Post | null {
  try {
    const parsed = v.safeParse(PostSchema, JSON.parse(body));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

function parseReason(reason: string): DeliveryReason | null {
  try {
    const parsed = v.safeParse(DeliveryReasonSchema, JSON.parse(reason));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

function isCursorStream(lane: string): lane is CursorStream {
  return (CURSOR_STREAMS as readonly string[]).includes(lane);
}

function isLane(lane: string): lane is CandidateLane {
  return (CANDIDATE_LANES as readonly string[]).includes(lane);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function* chunked(ids: readonly string[]): Generator<string[]> {
  for (let index = 0; index < ids.length; index += ID_CHUNK) {
    yield ids.slice(index, index + ID_CHUNK);
  }
}
