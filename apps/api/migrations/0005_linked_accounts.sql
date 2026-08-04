-- Third-party publishing credentials and their OAuth ceremony state.
--
-- These tables are server-only. Access tokens and client secrets never enter a
-- wire schema or a log; D1 is used because requests list/delete them by account
-- and must consume authorization state atomically.

CREATE TABLE linked_accounts (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host         TEXT NOT NULL,
  handle       TEXT NOT NULL,
  name         TEXT,
  access_token TEXT NOT NULL,
  linked_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, host)
);

CREATE TABLE oauth_apps (
  host          TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  client_secret TEXT NOT NULL,
  redirect_uri  TEXT NOT NULL
);

CREATE TABLE oauth_states (
  state      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX oauth_states_expires ON oauth_states (expires_at);
