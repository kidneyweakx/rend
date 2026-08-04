-- Relational indexes added by federation features after the original D1 spec.
-- Every value here is listed, counted, ordered, or joined by requests. R2 keeps
-- only complete objects addressed by an exact key (post bodies, signing keys,
-- WebAuthn credentials, and ingest dedupe markers).

CREATE TABLE sources (
  id            TEXT PRIMARY KEY,
  category      TEXT NOT NULL,
  added_at      INTEGER NOT NULL,
  last_run_at   INTEGER,
  last_imported INTEGER,
  last_problem  TEXT
);

-- Never-run sources sort first through COALESCE(last_run_at, 0).
CREATE INDEX sources_due ON sources (last_run_at, id);

CREATE TABLE source_subscriptions (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, source_id)
);

-- The primary key answers "what does this account follow?"; this inverse
-- answers "does anybody still follow this source?" before deregistration.
CREATE INDEX source_subscriptions_source
  ON source_subscriptions (source_id, user_id);

CREATE TABLE followers (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id     TEXT NOT NULL,
  inbox        TEXT,
  shared_inbox TEXT,
  handle       TEXT,
  followed_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, actor_id)
);

CREATE INDEX followers_user_time ON followers (user_id, followed_at);
