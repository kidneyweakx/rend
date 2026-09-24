-- Best-effort OS wakes. Client-owned feed spec §15.3, Phase 7.
--
-- The server's whole part in 資訊提醒 is to nudge a signed-in device, at most
-- twice a Taipei day, so it can run one bounded candidate sync and decide *on
-- the device* whether anything deserves a local notification. The push itself
-- is content-free: `{ kind: 'wake', generation }` and nothing else.
--
-- So this table holds a token and its bookkeeping, and nothing about what the
-- person reads. No cup names, toppings, keywords or info subscriptions (§4.1),
-- and no quiet hours or any other schedule — those live only on the device,
-- and the server does not get to know when somebody sleeps. Adding a column
-- that describes interests or routine here is changing the spec, not the
-- schema.
--
-- Guests have no row: OS alerts are signed-in only (§15.3.1), and a guest keeps
-- the foreground Info Inbox.
CREATE TABLE push_devices (
  -- The Expo push token. One device, one row: a token that registers under a
  -- second account moves (the old owner's row is replaced, not duplicated), so
  -- a shared phone is never woken twice per window for two accounts.
  token          TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Server-minted registration id, echoed in every wake. The device drops a
  -- wake whose generation is not the one it holds — which is how a wake that
  -- arrives after logout or an account switch is discarded rather than synced
  -- into the wrong profile. Rotates when the token changes owner; stable across
  -- idempotent re-registration by the same account.
  generation     TEXT NOT NULL,
  -- The person's switch. Off keeps the registration but sends nothing.
  wake_enabled   INTEGER NOT NULL DEFAULT 1,
  -- Set when Expo reports DeviceNotRegistered, at send time or in a receipt.
  -- Such a token is never woken again until the device registers it afresh.
  disabled_at    INTEGER,
  registered_at  INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  -- Wake bookkeeping. `last_wake_slot` is the Taipei-time window key the device
  -- was last claimed for ('YYYY-MM-DDTHH'), '' when never. Keys sort in time
  -- order, so "not yet woken in this window" is `last_wake_slot < ?` — and with
  -- two windows a day that is also the ≤ 2 wakes/day ceiling.
  last_wake_slot TEXT NOT NULL DEFAULT '',
  last_wake_at   INTEGER,
  -- Expo ticket id of the last wake, until its receipt has been read.
  receipt_id     TEXT
);

-- Account deletion, unregister-on-logout and the per-account device cap.
CREATE INDEX push_devices_user ON push_devices (user_id, updated_at);

-- The wake claim: enabled, live tokens, least recently woken first.
CREATE INDEX push_devices_wakeable ON push_devices (last_wake_slot, token)
  WHERE wake_enabled = 1 AND disabled_at IS NULL;

-- Receipts still to read, oldest first.
CREATE INDEX push_devices_receipts ON push_devices (last_wake_at)
  WHERE receipt_id IS NOT NULL;
