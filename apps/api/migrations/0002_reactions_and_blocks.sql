-- The other half of the feed page.
--
-- These two were the reason a feed page cost 22 R2 Class A operations: one
-- `list()` per post to count three reactions, plus one for the viewer's block
-- list. As tables they are a join and a subquery on the queries already being
-- made, so the page drops to zero R2 operations. See spec.md §2.4.

-- One row per (post, person). Reacting twice writes the same key again and
-- changes nothing, which is what makes it idempotent by construction rather
-- than by a check — the same property the R2 layout had, kept.
--
-- There is deliberately no denormalised counter column. In R2 a counter would
-- have needed a read-modify-write that drifts under concurrency; in D1 it could
-- be made exact, but counting straight off these rows is exact *without* a
-- reconciliation story to get wrong, and a count that silently drifts is the
-- kind of confident-looking number rule 8 exists to stop. If a page ever reads
-- too many rows this way, the fix is a counter maintained inside the same
-- transaction as the row — not a cache updated next to it.
CREATE TABLE reactions (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  kind    TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

-- Account deletion, which has to find every reaction somebody left anywhere.
-- The primary key covers the other direction.
CREATE INDEX reactions_user ON reactions (user_id);

-- One row per direction. Applied inside the candidate query rather than as a
-- filter in the app, so a block actually stops content being served instead of
-- being something a patched client could skip.
CREATE TABLE blocks (
  blocker_id TEXT NOT NULL,
  blocked_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

-- Deleting an account has to clear blocks *of* it as well as blocks *by* it:
-- leaving one behind would keep silencing somebody on behalf of an account that
-- no longer exists. The primary key answers the by-direction.
CREATE INDEX blocks_blocked ON blocks (blocked_id);
