-- 訂閱（幫忙付水費）and the free AI-softening quota. spec.md §3.
--
-- Not 聯邦訂閱 — following a fediverse source is `source_subscriptions`. This is
-- the one thing xrend sells.

-- One row per account, written by the RevenueCat webhook and by
-- `POST /v1/subscription/refresh`. Read on every authenticated request, for
-- free: `requireSession` already reads the `users` row for `token_epoch`, and
-- this is a LEFT JOIN on that same query rather than a second round trip.
--
-- The stored status is what the store last said. Whether it grants anything
-- *now* is decided at read time by `effectiveSubscription()` in @repo/core —
-- past `expires_at` is expired even if the EXPIRATION webhook never arrived, and
-- a SANDBOX row never unlocks production.
CREATE TABLE subscriptions (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- active | grace | expired | revoked
  status          TEXT NOT NULL,
  -- The RevenueCat entitlement id this row is about (REVENUECAT_ENTITLEMENT).
  entitlement     TEXT NOT NULL,
  product_id      TEXT NOT NULL,
  -- APP_STORE | PLAY_STORE | …, as RevenueCat spells it.
  store           TEXT NOT NULL,
  -- UNIQUE is the rule, not an optimisation: one store subscription feeds one
  -- xrend account. A TRANSFER moves it, which is why the TRANSFER handler
  -- deletes the old owner's row before writing the new one — the other order
  -- is a constraint violation, and the new account never gets what it paid for.
  original_txn_id TEXT NOT NULL UNIQUE,
  expires_at      INTEGER NOT NULL,
  -- PRODUCTION | SANDBOX. Stored so a TestFlight receipt can be told apart
  -- from a real one after the fact.
  environment     TEXT NOT NULL,
  -- The event's own timestamp, not arrival time: webhooks retry and arrive out
  -- of order, and an older event must not overwrite a newer one.
  updated_at      INTEGER NOT NULL
);

-- Free AI softens used, per account per Taipei-time month.
--
-- `period` is the key, so there is no reset job: a new month is a new row, and
-- last month's row is simply never read again. Written only when a model
-- rewrite was actually adopted — see `softenerFor()`. An account that never
-- presses the button never gets a row.
CREATE TABLE ai_quota (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- 'YYYY-MM', Taipei time. See `quotaPeriod()` in @repo/core.
  period   TEXT NOT NULL,
  used     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, period)
);
