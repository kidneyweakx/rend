-- Per-source backoff for the 聯邦來源 poller.
--
-- Until now a source that failed was simply the stalest row again next round:
-- `dueSources` orders by `last_run_at`, and a failure records a run like any
-- other. So a dead host was asked every time its turn came, and a host that was
-- rate limiting us (matters.town does, hard) was asked again as soon as it had
-- said no — which is how a rate limit becomes a block.
--
-- Two numbers, both with defaults so every existing registration reads as
-- "healthy, due now" the moment this applies and nothing is skipped by a
-- deploy:
--
--   consecutive_failures  failed reads since the last success. Drives the
--                         exponential half of the schedule; reset to 0 on any
--                         successful read, including one that found nothing.
--   retry_after           epoch ms before which the source is not due. 0 means
--                         due now. Set from the failure count and the kind of
--                         failure — see `backoffFor` in storage/sources.ts.
ALTER TABLE sources ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN retry_after INTEGER NOT NULL DEFAULT 0;

-- "Which sources are due?" and "how many are backing off?" — both a range on
-- this column. The registry is small, but the scheduler asks every 15 minutes.
CREATE INDEX sources_retry_after ON sources (retry_after);
