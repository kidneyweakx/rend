-- Phase 1 of the client-owned feed: the server stops ranking and starts
-- supplying candidates. See docs/specs/2026-08-05-client-owned-feed-cups-design.md
-- §5.3 and §5.4.
--
-- The two partial indexes turn a property the old feed merely enjoyed into one
-- a query can be held to; `post_sources` normalises acquisition provenance and
-- becomes its authoritative read model; the tombstone table records the single
-- event the existing schema cannot answer; and the meta row stores a number
-- that was previously going to be guessed.

-- ---------------------------------------------------------------------------
-- The hot window becomes a predicate, not a hope.
--
-- The current feed reads zero R2 objects for a reason easily mistaken for a
-- guarantee: it only ever scans the newest window, and `posts.text` holds 180
-- days, so page one is always inside it. The candidate lanes break that
-- premise — Following and Channels page backwards through *one* actor or *one*
-- source, and a quiet account leaves the window after a few pages, at which
-- point `resolve()` reads the body back at one R2 GET per row.
--
-- `AND text IS NOT NULL` on the lane queries is what makes that impossible.
-- These indexes are what stop the predicate from costing a scan: the moment
-- `evictColdBodies()` sets `text` to NULL the row leaves them, which is exactly
-- the semantics the candidate supply wants — a row with no body is not a
-- candidate, and no query has to remember that.

-- Explore. Same shape as `posts_feed`, restricted to rows that still carry a
-- body, so the lane cannot page its way out of the window.
CREATE INDEX posts_feed_hot ON posts (hidden_at, raw, id) WHERE text IS NOT NULL;

-- The same scan for a 暴力模式 reader, who asked for both values of `raw`.
--
-- Not redundant, and it was measured rather than assumed: with only the index
-- above, `raw` is unconstrained, the range scan loses its ordering, and
-- `EXPLAIN QUERY PLAN` answers `USE TEMP B-TREE FOR ORDER BY` — a sort reads
-- every matching row in the window before the LIMIT can discard them, which is
-- the whole hot window rather than the 30 rows that were asked for.
--
-- The alternative was reordering the index above to (hidden_at, id, raw) and
-- letting one index serve both readers. That was rejected: `raw` would then be
-- a per-row filter, so on an instance where anybody has 暴力模式 on — the only
-- instance where raw rows exist at all — every *ordinary* reader would pay to
-- scan past uncooled posts they are not allowed to see. Better to charge the
-- extra index write than to charge the majority reader for a minority mode.
CREATE INDEX posts_feed_hot_all ON posts (hidden_at, id) WHERE text IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Acquisition provenance is many-to-many.
--
-- The same ActivityPub object can arrive through an actor outbox, a tag
-- timeline, and several tags. `posts.source_id` predates that fact and remains
-- only as the first/primary provenance for old readers. This relation is the
-- authoritative source index for every new read.
--
-- `source_id` deliberately has no foreign key to `sources`: the final
-- unsubscribe removes the polling registry row, but must not erase the truthful
-- history of how an already-ingested post arrived. The post side does cascade,
-- because provenance for a deleted post has nothing left to describe.
CREATE TABLE post_sources (
  post_id   TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  PRIMARY KEY (post_id, source_id)
);

CREATE INDEX post_sources_source ON post_sources (source_id, post_id);

-- Preserve every association the scalar schema was capable of representing.
INSERT INTO post_sources (post_id, source_id)
SELECT id, source_id FROM posts WHERE source_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Invalidations: three events the client has to hear about, two of which are
-- already stored.
--
-- There is deliberately no `visibility_events` log. Hiding and blocking each
-- already write a timestamp, and a log would mean an extra write on every one
-- of them plus a second retention sweep — to answer a question the existing
-- rows answer. See §5.3.

-- "What was hidden since this cursor?" `posts_hidden` is on `id`, which orders
-- the review queue by post age; this one orders by the moment of hiding, which
-- is the only column a cursor over hide events can range over.
CREATE INDEX posts_hidden_at ON posts (hidden_at) WHERE hidden_at IS NOT NULL;

-- Deletion is the one event that leaves nothing behind: `deletePost` removes
-- the row. Without this table a deleted post stays in every device's reservoir
-- until its 7-day TTL expires — the same lie as an "already deleted" account
-- whose posts are still up, moved somewhere harder to see.
--
-- 8 days, one day longer than that TTL, so the tombstone always outlives the
-- copy it invalidates. Rows only appear when something is deleted, and the
-- sweep rides on the eviction cron that already runs every 15 minutes.
CREATE TABLE post_deletions (
  post_id    TEXT PRIMARY KEY,
  deleted_at INTEGER NOT NULL
);

-- Both directions of the retention window: the cursor read and the sweep.
CREATE INDEX post_deletions_at ON post_deletions (deleted_at);

-- ---------------------------------------------------------------------------
-- Measured facts about storage. One row so far.
--
-- `hot_window_since` is the oldest `created_at` that still carries a body after
-- the last eviction — the real edge of the candidate supply, which the response
-- reports as `coveredSince`. It has to be measured rather than derived from
-- TEXT_WINDOW_DAYS: `evictColdBodies()` has two gates and the 400k-row one wins
-- whenever the federated ingest is busy, so the true window can be far shorter
-- than 180 days. Saying 180 when it is 30 is the kind of confident-looking
-- number rule 8 exists to stop.
--
-- `value` is nullable on purpose: "measured, and nothing is covered" is a real
-- answer, and it must not be confused with the 180-day default it replaced.
CREATE TABLE storage_meta (
  key        TEXT PRIMARY KEY,
  value      INTEGER,
  updated_at INTEGER NOT NULL
);
