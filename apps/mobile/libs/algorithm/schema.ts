// `xrend.algorithm.db` — the SQLite half of the local pipeline (§13.1).
//
// MMKV is the window, SQLite is the inventory, and the two never store the same
// thing. What lives here is everything that grows, needs retention or a range
// query, and has to be written inside a transaction: the candidate reservoir,
// its delivery reasons, per-cup shown/dismissed history, lane cursors, post
// embeddings, info subscriptions and the local info inbox.
//
// ## `profile_key` is in every primary key, not just every table
//
// §6.1 is not "keep the accounts tidy", it is "account A and account B, and
// guest and account, must never be able to read each other's rows". A column
// alone would leave that to whoever writes the next `WHERE` clause. Putting it
// first in every primary key and every index means the correct query is also
// the fast one, and a query that forgot it does not merely leak — it does a
// full scan, which is the kind of mistake that shows up.
//
// ## No `WITHOUT ROWID`
//
// Tempting for pure primary-key lookups, but three of these tables are swept by
// "keep the newest N", and `DELETE ... WHERE rowid IN (SELECT rowid ... LIMIT -1
// OFFSET n)` is the only form of that which is exact. A retention bound that
// keeps "about 1000" is a bound nobody can test.

import type { AlgorithmDatabase } from "./types";

/**
 * Create everything, idempotently.
 *
 * Safe to run on every open: `IF NOT EXISTS` throughout, and no migration step
 * exists yet because there is no deployed version of this database to migrate
 * from. The embedding table used to live in a separate `embedding-prototype.db`
 * with no `profile_key`; that was Phase 0 scaffolding and is simply abandoned —
 * embeddings are a cache, so the cost of not migrating it is one recompute.
 */
export async function applySchema(db: AlgorithmDatabase): Promise<void> {
  await db.execAsync(SCHEMA);
  await addMissingColumns(db);
}

/**
 * Columns added after a table first shipped to a device.
 *
 * `CREATE TABLE IF NOT EXISTS` never alters a table that already exists, so a
 * column added to the DDL above only reaches fresh installs. Each entry here is
 * also present in that DDL; this only backfills older files. Additive and
 * nullable on purpose — a migration that rewrites rows is one that can fail
 * halfway through somebody's inbox.
 */
const ADDED_COLUMNS: readonly {
  table: (typeof ALGORITHM_TABLES)[number];
  column: string;
  type: string;
}[] = [
  { table: "inbox_items", column: "author_id", type: "TEXT" },
  { table: "inbox_items", column: "body", type: "TEXT" },
  { table: "inbox_items", column: "matched", type: "TEXT" },
];

async function addMissingColumns(db: AlgorithmDatabase): Promise<void> {
  const existing = new Map<string, Set<string>>();
  for (const { table, column, type } of ADDED_COLUMNS) {
    let columns = existing.get(table);
    if (!columns) {
      const rows = await db.getAllAsync<{ name: string }>(
        `PRAGMA table_info(${table})`,
      );
      columns = new Set(rows.map((row) => row.name));
      existing.set(table, columns);
    }
    if (columns.has(column)) continue;
    await db.execAsync(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    columns.add(column);
  }
  // Needs `author_id`, so it cannot live in SCHEMA for a pre-existing table.
  await db.execAsync(
    "CREATE INDEX IF NOT EXISTS inbox_items_author ON inbox_items (profile_key, author_id)",
  );
}

/** Every table this database owns, newest-first in the order they are swept. */
export const ALGORITHM_TABLES = [
  "candidate_reasons",
  "candidates",
  "cup_history",
  "lane_cursors",
  "post_embeddings",
  "rule_embeddings",
  "info_subscriptions",
  "inbox_items",
  "declined_suggestions",
  "device_source_state",
  "device_imports",
] as const;

/** Regenerable state removed by Settings → Clear cache, not user declarations. */
export const ALGORITHM_CACHE_TABLES = [
  "candidate_reasons",
  "candidates",
  "cup_history",
  "lane_cursors",
  "post_embeddings",
  "rule_embeddings",
  "device_source_state",
  "device_imports",
] as const;

const SCHEMA = `
PRAGMA journal_mode = WAL;

-- The candidate reservoir. One row per post per profile; the body is the wire
-- \`Post\` as JSON, because nothing in it is queried — the ranker reads the
-- whole post or none of it.
CREATE TABLE IF NOT EXISTS candidates (
  profile_key TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  -- Lifted out of the body so that withdrawing a blocked author is one
  -- statement instead of parsing every stored post to find out who wrote it.
  author_id   TEXT NOT NULL,
  body        TEXT NOT NULL,
  -- The post's own timestamp. Ranking freshness and the 7-day outer bound.
  created_at  INTEGER NOT NULL,
  -- When this device received it. The reservoir's primary retention clock
  -- (§13.2) and the window \`readCandidates\` filters on.
  received_at INTEGER NOT NULL,
  PRIMARY KEY (profile_key, post_id)
);

-- The 48-hour window and the "keep newest 2000" cap both order by arrival, and
-- so does every read that asks "what is still fresh for this profile".
CREATE INDEX IF NOT EXISTS candidates_received
  ON candidates (profile_key, received_at);

-- Handing the ranker a bounded, freshest-first slice, and the 7-day outer bound
-- in \`retention.ts\`.
CREATE INDEX IF NOT EXISTS candidates_created
  ON candidates (profile_key, created_at);

-- \`removeAuthors()\` — a block invalidation names an author, not posts.
CREATE INDEX IF NOT EXISTS candidates_author
  ON candidates (profile_key, author_id);

-- Delivery reasons are a relation, not a JSON column on \`candidates\`.
--
-- §5.3: one post arriving on several lanes is stored once and keeps every
-- reason. As a blob that would mean read-modify-write on every merge, with two
-- concurrent lanes able to clobber each other's reason. As rows it is an upsert
-- per reason and the union is whatever survived.
CREATE TABLE IF NOT EXISTS candidate_reasons (
  profile_key TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  -- Derived from the reason's identity (\`following:<label>\`,
  -- \`subscribed_source:<id>\`, \`explore\`) so re-delivery updates in place
  -- instead of accumulating duplicates of the same lane.
  reason_key  TEXT NOT NULL,
  reason      TEXT NOT NULL,
  PRIMARY KEY (profile_key, post_id, reason_key)
);

-- Reads are always "reasons for these post ids", which the primary key's
-- (profile_key, post_id) prefix already serves. No second index.

-- Per-cup shown/dismissed. §6.1: deleting a cup must not touch the shared
-- candidates, so this is the only place a cup's own state lives.
CREATE TABLE IF NOT EXISTS cup_history (
  profile_key TEXT NOT NULL,
  cup_id      TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('shown', 'dismissed')),
  at          INTEGER NOT NULL,
  PRIMARY KEY (profile_key, cup_id, post_id)
);

-- The 7-day history sweep (§13.2). Reads go through the primary key.
CREATE INDEX IF NOT EXISTS cup_history_at
  ON cup_history (profile_key, at);

-- Three lane cursors plus the policy cursor. Four rows per profile, forever.
CREATE TABLE IF NOT EXISTS lane_cursors (
  profile_key   TEXT NOT NULL,
  lane          TEXT NOT NULL
                CHECK (lane IN ('following', 'channels', 'explore', 'policy')),
  cursor        TEXT,
  exhausted     INTEGER NOT NULL DEFAULT 0,
  -- Measured, nullable, never absent: a lane that omits it is a lane that
  -- truncated without saying so.
  covered_since INTEGER,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (profile_key, lane)
);

-- Post embeddings (§13.1). Moved here from \`embedding-prototype.db\` and given
-- a \`profile_key\`: the model artifact is shared across profiles, its output
-- about a specific profile's candidates is not.
CREATE TABLE IF NOT EXISTS post_embeddings (
  profile_key   TEXT NOT NULL,
  post_id       TEXT NOT NULL,
  model_version TEXT NOT NULL,
  dimension     INTEGER NOT NULL,
  embedding     BLOB NOT NULL,
  computed_at   INTEGER NOT NULL,
  PRIMARY KEY (profile_key, post_id, model_version)
);

-- The 1000-row LRU (§13.2) evicts by \`computed_at\`.
CREATE INDEX IF NOT EXISTS post_embeddings_lru
  ON post_embeddings (profile_key, computed_at);

-- Query vectors for user-owned semantic toppings and avoids. The target text
-- is part of the key so replacing a rule target under the same id cannot read
-- a stale vector. These rows share the profile/model partition and retention
-- semantics of post_embeddings, but are kept separate from post ids.
CREATE TABLE IF NOT EXISTS rule_embeddings (
  profile_key   TEXT NOT NULL,
  rule_id       TEXT NOT NULL,
  target        TEXT NOT NULL,
  model_version TEXT NOT NULL,
  dimension     INTEGER NOT NULL,
  embedding     BLOB NOT NULL,
  computed_at   INTEGER NOT NULL,
  PRIMARY KEY (profile_key, rule_id, target, model_version)
);

CREATE INDEX IF NOT EXISTS rule_embeddings_lru
  ON rule_embeddings (profile_key, computed_at);

-- Which toppings are worth an inbox item (§7.5). The only store for them —
-- they used to have an MMKV twin, and two stores for one declaration is two
-- answers to "is this on". \`info-subscriptions.ts\` owns every write.
CREATE TABLE IF NOT EXISTS info_subscriptions (
  profile_key      TEXT NOT NULL,
  cup_id           TEXT NOT NULL,
  topping_id       TEXT NOT NULL,
  -- User intent only. The OS permission state is the authority (§7.5).
  os_alert_enabled INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  PRIMARY KEY (profile_key, cup_id, topping_id)
);

-- The local info inbox (§15.2). One item per post per device — the primary key
-- is what enforces 「同一 post 在同一裝置只產生一個 item」, and \`cup_ids\`
-- holds every cup it matched so the item can deep-link to the best one.
--
-- \`body\` is a snapshot of the post because an item lives 30 days and the
-- candidate it came from lives 48 hours: without it, most of the inbox would be
-- rows pointing at nothing. \`author_id\` is lifted out for the same reason as
-- on \`candidates\` — a block has to reach an item whose candidate already aged
-- out. \`matched\` is the toppings that produced it, as JSON, so the row can say
-- why it exists without re-deriving it from a recipe that may have changed.
-- All three are backfilled onto older files by \`addMissingColumns()\`.
CREATE TABLE IF NOT EXISTS inbox_items (
  profile_key    TEXT NOT NULL,
  post_id        TEXT NOT NULL,
  cup_ids        TEXT NOT NULL,
  primary_cup_id TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  read_at        INTEGER,
  author_id      TEXT,
  body           TEXT,
  matched        TEXT,
  PRIMARY KEY (profile_key, post_id)
);

-- 30 days or 100 items, whichever hits first (§13.2). Both order by arrival.
CREATE INDEX IF NOT EXISTS inbox_items_created
  ON inbox_items (profile_key, created_at);

-- 「多一點」 options somebody explicitly turned down (§7.4, §13.2). Only a hash
-- of the normalized target is kept: this table exists to push an option down
-- the list for 30 days, not to remember what the person did not want to read.
CREATE TABLE IF NOT EXISTS declined_suggestions (
  profile_key TEXT NOT NULL,
  target_hash TEXT NOT NULL,
  declined_at INTEGER NOT NULL,
  PRIMARY KEY (profile_key, target_hash)
);

CREATE INDEX IF NOT EXISTS declined_suggestions_at
  ON declined_suggestions (profile_key, declined_at);
-- Run state for each source this phone fetches itself (libs/fediverse). The
-- list of sources is user-declared and lives in MMKV prefs; this is only what
-- happened the last time we asked, so clearing it costs one early re-fetch.
CREATE TABLE IF NOT EXISTS device_source_state (
  profile_key   TEXT NOT NULL,
  source_id     TEXT NOT NULL,
  last_run_at   INTEGER,
  last_ok_at    INTEGER,
  -- A SourceProblem, or NULL after a read that worked.
  last_problem  TEXT,
  last_sampled  INTEGER,
  last_imported INTEGER,
  -- Consecutive failures, for the backoff. Reset by a read that works.
  failures      INTEGER NOT NULL DEFAULT 0,
  next_run_at   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_key, source_id)
);

-- What this phone has imported, per source. Three jobs:
--
--  * dedupe across runs, including after the candidate aged out of the 48-hour
--    window — without it the next read would put the same post back as new;
--  * dedupe across sources, by object id and by canonical URL (a Matters
--    article arrives as an Article and a companion Note with one URL);
--  * reconcile: a post from this source inside a fresh read's covered window
--    and missing from it has been deleted upstream (core fediverse/window.ts).
--
-- Deliberately outside \`removePosts()\`: withdrawing a post locally must not
-- forget that it was seen, or the next read would import it again.
CREATE TABLE IF NOT EXISTS device_imports (
  profile_key TEXT NOT NULL,
  source_id   TEXT NOT NULL,
  object_id   TEXT NOT NULL,
  url         TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (profile_key, source_id, object_id)
);

CREATE INDEX IF NOT EXISTS device_imports_window
  ON device_imports (profile_key, source_id, created_at);
CREATE INDEX IF NOT EXISTS device_imports_object
  ON device_imports (profile_key, object_id);
CREATE INDEX IF NOT EXISTS device_imports_url
  ON device_imports (profile_key, url);
`;
