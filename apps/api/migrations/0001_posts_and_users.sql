-- D1 是索引，R2 是內容庫。
--
-- Every column here is something a request has to filter, sort, count or join
-- on. The one exception is `text` / `original_text`, which are a *bounded cache*
-- of the newest posts' bodies — R2 stays the permanent archive, and a row whose
-- text has been evicted reads it back from there.
--
-- Why not put the bodies here permanently: D1 has a hard 10 GB ceiling, and the
-- federated ingest's volume is decided by other people's servers. Handing a
-- capped resource to an uncapped external source is a slow way to run out.
--
-- Why not leave the indexes in R2: a feed page cost 22 Class A operations, 20 of
-- them one `list()` per post just to count three reactions. See spec.md §1.

CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  -- The ActivityPub `preferredUsername`. Derived from the id by a one-way
  -- function, so serving `/ap/users/u8d9b9551` needs the mapping stored to get
  -- back to the account. Replaces `fediverse/usernames/<name>.json`.
  username     TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  -- Bumped by 「登出所有裝置」. Every token carries the value it was signed
  -- under, so raising this invalidates all of them at once.
  token_epoch  INTEGER NOT NULL DEFAULT 0,
  -- 暴力模式. Decides what the *server* returns, so it lives on the account
  -- rather than in a client preference.
  violent_mode INTEGER NOT NULL DEFAULT 0
);

-- "Does anyone want uncooled imports?", asked once per ingest round. Replaces
-- the `flags/violent/<userId>` zero-byte registry, which existed only because
-- answering it in R2 would otherwise have meant reading every account record.
CREATE INDEX users_violent ON users (violent_mode) WHERE violent_mode = 1;

CREATE TABLE posts (
  id            TEXT PRIMARY KEY,
  -- 'u_<uuid>' for a local account, 'remote:@who@host' for a federated import.
  author_id     TEXT NOT NULL,
  category      TEXT NOT NULL,
  -- The ranking input: `residualHeat.score`, i.e. what survived the cooler.
  heat          REAL NOT NULL,
  -- The full HeatReport. Read out whole for the wire, never queried — so it
  -- stays JSON rather than becoming a second copy of a @repo/core type that
  -- would have to be kept in sync.
  heat_json     TEXT NOT NULL,
  softened_by   TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  -- NULL = in circulation. Set when reports pulled it pending review; the
  -- author can still read and delete their own, and the operator can restore.
  hidden_at     INTEGER,
  -- 暴力模式: imported without being cooled. Only visible to accounts that
  -- turned the mode on, which is why it is a column and not a body field —
  -- the candidate query has to drop these before ranking, for everyone else.
  raw           INTEGER NOT NULL DEFAULT 0,
  -- Which 聯邦來源 pulled this in. Replaces the `srcposts/<sourceId>/<postId>`
  -- index entirely: one column plus one index, and no link to keep in sync.
  source_id     TEXT,
  remote_json   TEXT,
  topics_json   TEXT NOT NULL DEFAULT '[]',
  -- Hot-window cache. NULL once evicted — read the body back from R2.
  text          TEXT,
  original_text TEXT
);

-- Every one of these orders by `id`, not `created_at`.
--
-- A post id starts with an *inverted* zero-padded timestamp, so ascending id is
-- descending time — the property the R2 key layout was built around, kept
-- because it is still the useful one here: it makes newest-first a plain range
-- scan, it is unique so paging cannot loop on a tie, and `id > ?` is a cursor
-- the wire can carry as the opaque string it already is.

-- The feed's candidate scan. Both leading columns are the filters applied
-- before the ordering, so this is one range scan per page.
CREATE INDEX posts_feed ON posts (hidden_at, raw, id);

-- 「我的貼文」. Replaces `authors/<userId>/<postId>`, which existed only so that
-- listing your own writing would not have to admit it stopped scanning early.
CREATE INDEX posts_author ON posts (author_id, id);

-- One 聯邦來源's imports. Replaces `srcposts/<sourceId>/<postId>`.
CREATE INDEX posts_source ON posts (source_id, id) WHERE source_id IS NOT NULL;

-- The operator review queue, which used to be a bounded scan of every object in
-- `posts/` that had to report `truncated` when it ran out of budget.
CREATE INDEX posts_hidden ON posts (id) WHERE hidden_at IS NOT NULL;

-- 暴力模式's count, which for the same reason no longer has to return `null`
-- when it runs out of scan budget.
CREATE INDEX posts_raw ON posts (id) WHERE raw = 1;

-- The hot-window eviction sweep: the oldest rows that still carry a body.
CREATE INDEX posts_evictable ON posts (created_at) WHERE text IS NOT NULL;
