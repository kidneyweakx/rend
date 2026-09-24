// §13.2, one function per line of the table.
//
// | 資料 | Retention |
// |---|---|
// | shown／dismissed history | 7 天 |
// | Candidate Reservoir | 48 小時時間窗為主；7 天或 2000 posts 為外圈硬上限 |
// | embeddings | 1000 posts LRU，model 升版全清 |
// | Info Inbox | 30 天或 100 items，先到者 |
// | rejected suggestion cooldown | 30 天，只存 normalized target hash |
//
// The bounds are constants because §21.3 says so: they are knobs tuned against
// real arrival rates, not design decisions to be reopened. They are exported so
// a test can assert against the same number the sweep uses instead of restating
// it.

import type { AlgorithmDatabase } from './types';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * §6.1: 「深度由時間窗決定，不由 post 數決定」.
 *
 * Depth has to be time, because arrival rate is decided by how many federated
 * sources this person subscribed to and we do not know that in advance. A fixed
 * post count is wrong for everyone: too shallow for the heavy subscriber, and a
 * hoard of unrankable old posts for the light one.
 */
export const CANDIDATE_WINDOW_MS = 48 * HOUR_MS;

/**
 * The outer age bound, and the reason it is measured on a *different* clock
 * from the window.
 *
 * `CANDIDATE_WINDOW_MS` sweeps by arrival, so on its own it would never let
 * anything reach seven days. This one sweeps by the post's own timestamp, and
 * it catches the case the window cannot see: a federated backfill handing this
 * device something written last month, one minute ago. Fresh by arrival, stale
 * by every measure that matters to a reader.
 */
export const CANDIDATE_MAX_AGE_MS = 7 * DAY_MS;

/**
 * §21.2-8: raised from 500 so the reservoir goes deeper and syncs go down.
 * A storage ceiling, not the depth control — normal use does not reach it.
 */
export const CANDIDATE_MAX_ROWS = 2000;

/** §13.2: shown／dismissed history, 7 days. */
export const HISTORY_MAX_AGE_MS = 7 * DAY_MS;

/** §13.2: embeddings, 1000 posts LRU. */
export const EMBEDDING_MAX_ROWS = 1000;

/** §13.2: Info Inbox, 30 days or 100 items, whichever hits first. */
export const INBOX_MAX_AGE_MS = 30 * DAY_MS;
export const INBOX_MAX_ITEMS = 100;

/** §13.2: rejected suggestion cooldown, 30 days. */
export const DECLINED_SUGGESTION_MAX_AGE_MS = 30 * DAY_MS;

/**
 * How long a device import marker outlives its post's own timestamp.
 *
 * The fetcher refuses anything older than `CANDIDATE_MAX_AGE_MS` by the post's
 * own clock, so a marker only has to last until its post is that old — plus a
 * day of slack for the difference between the remote server's clock and ours.
 * Any sooner and a post still on a source's first page could come back as new.
 */
export const DEVICE_IMPORT_MAX_AGE_MS = CANDIDATE_MAX_AGE_MS + DAY_MS;

export interface SweepOptions {
  /**
   * The model version whose embeddings are still worth keeping.
   *
   * §13.2 「model 升版全清」: an embedding produced by a different model is not
   * a stale cache entry, it is a vector in a different space. Comparing it to
   * one from the current model would produce a number that looks like a
   * similarity and is not — rule 8, in float form.
   *
   * Omitted, the sweep leaves every version alone. The caller knows which model
   * is loaded; this file does not.
   */
  modelVersion?: string;
}

export interface SweepResult {
  candidatesRemoved: number;
  embeddingsRemoved: number;
  historyRemoved: number;
  inboxRemoved: number;
  declinesRemoved: number;
  importsRemoved: number;
}

/**
 * Bring one profile's stored rows back inside every §13.2 bound.
 *
 * Scoped to a profile because it is called after a sync, and a sync belongs to
 * whoever is signed in — sweeping another namespace on their behalf would mean
 * one profile's activity decides when another profile's rows expire.
 *
 * `now` is a parameter for the usual reason: a retention bound whose test has
 * to sleep is a retention bound nobody tests.
 */
export async function sweep(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number,
  options: SweepOptions = {}
): Promise<SweepResult> {
  const result: SweepResult = {
    candidatesRemoved: 0,
    embeddingsRemoved: 0,
    historyRemoved: 0,
    inboxRemoved: 0,
    declinesRemoved: 0,
    importsRemoved: 0,
  };

  await db.withTransactionAsync(async () => {
    result.candidatesRemoved =
      (await sweepCandidateWindow(db, profileKey, now)) +
      (await sweepCandidateAge(db, profileKey, now)) +
      (await sweepCandidateCount(db, profileKey));
    if (result.candidatesRemoved > 0) await pruneOrphanReasons(db, profileKey);

    result.historyRemoved = await sweepHistory(db, profileKey, now);

    result.embeddingsRemoved =
      (await wipeEmbeddingsForModelChange(db, profileKey, options.modelVersion)) +
      (await sweepEmbeddingLru(db, profileKey));

    result.inboxRemoved =
      (await sweepInboxAge(db, profileKey, now)) + (await sweepInboxCount(db, profileKey));

    result.declinesRemoved = await sweepDeclinedSuggestions(db, profileKey, now);
    result.importsRemoved = await sweepDeviceImports(db, profileKey, now);
  });

  return result;
}

/**
 * §13.2 「Candidate Reservoir — 48 小時時間窗為主」.
 *
 * The primary control, and the only one that normally fires. Arrival clock, the
 * same one `readCandidates` filters on, so what the sweep keeps and what the
 * ranker can see are the same set rather than two definitions of "fresh".
 */
async function sweepCandidateWindow(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number
): Promise<number> {
  const result = await db.runAsync(
    'DELETE FROM candidates WHERE profile_key = ? AND received_at < ?',
    [profileKey, now - CANDIDATE_WINDOW_MS]
  );
  return result.changes;
}

/** §13.2 「7 天…為外圈硬上限」 — measured on the post's own timestamp. */
async function sweepCandidateAge(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number
): Promise<number> {
  const result = await db.runAsync(
    'DELETE FROM candidates WHERE profile_key = ? AND created_at < ?',
    [profileKey, now - CANDIDATE_MAX_AGE_MS]
  );
  return result.changes;
}

/**
 * §13.2 「…或 2000 posts 為外圈硬上限」.
 *
 * Newest 2000 by arrival survive. `LIMIT -1 OFFSET n` is "everything after the
 * first n", which makes the bound exact rather than approximately-2000 — an
 * upper bound that keeps "about" 2000 rows is one no test can pin down.
 */
async function sweepCandidateCount(
  db: AlgorithmDatabase,
  profileKey: string
): Promise<number> {
  const result = await db.runAsync(
    `DELETE FROM candidates WHERE rowid IN (
       SELECT rowid FROM candidates WHERE profile_key = ?
       ORDER BY received_at DESC, rowid DESC
       LIMIT -1 OFFSET ?
     )`,
    [profileKey, CANDIDATE_MAX_ROWS]
  );
  return result.changes;
}

/** §13.2 「shown／dismissed history — 7 天」. */
async function sweepHistory(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number
): Promise<number> {
  const result = await db.runAsync(
    'DELETE FROM cup_history WHERE profile_key = ? AND at < ?',
    [profileKey, now - HISTORY_MAX_AGE_MS]
  );
  return result.changes;
}

/**
 * §13.2 「embeddings — model 升版全清」.
 *
 * Exported because a model swap is not a scheduled sweep: it happens when the
 * adapter finds the artifact's version has moved, and the old vectors have to
 * be gone before anything reads one.
 */
export async function wipeEmbeddingsForModelChange(
  db: AlgorithmDatabase,
  profileKey: string,
  modelVersion: string | undefined
): Promise<number> {
  if (modelVersion === undefined) return 0;
  const posts = await db.runAsync(
    'DELETE FROM post_embeddings WHERE profile_key = ? AND model_version <> ?',
    [profileKey, modelVersion]
  );
  const rules = await db.runAsync(
    'DELETE FROM rule_embeddings WHERE profile_key = ? AND model_version <> ?',
    [profileKey, modelVersion]
  );
  return posts.changes + rules.changes;
}

/** §13.2 「embeddings — 1000 posts LRU」, least-recently-computed first. */
async function sweepEmbeddingLru(
  db: AlgorithmDatabase,
  profileKey: string
): Promise<number> {
  const posts = await db.runAsync(
    `DELETE FROM post_embeddings WHERE rowid IN (
       SELECT rowid FROM post_embeddings WHERE profile_key = ?
       ORDER BY computed_at DESC, rowid DESC
       LIMIT -1 OFFSET ?
     )`,
    [profileKey, EMBEDDING_MAX_ROWS]
  );
  const rules = await db.runAsync(
    `DELETE FROM rule_embeddings WHERE rowid IN (
       SELECT rowid FROM rule_embeddings WHERE profile_key = ?
       ORDER BY computed_at DESC, rowid DESC
       LIMIT -1 OFFSET ?
     )`,
    [profileKey, EMBEDDING_MAX_ROWS]
  );
  return posts.changes + rules.changes;
}

/** §13.2 「Info Inbox — 30 天…先到者」. */
async function sweepInboxAge(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number
): Promise<number> {
  const result = await db.runAsync(
    'DELETE FROM inbox_items WHERE profile_key = ? AND created_at < ?',
    [profileKey, now - INBOX_MAX_AGE_MS]
  );
  return result.changes;
}

/** §13.2 「Info Inbox — …或 100 items，先到者」. */
async function sweepInboxCount(
  db: AlgorithmDatabase,
  profileKey: string
): Promise<number> {
  const result = await db.runAsync(
    `DELETE FROM inbox_items WHERE rowid IN (
       SELECT rowid FROM inbox_items WHERE profile_key = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT -1 OFFSET ?
     )`,
    [profileKey, INBOX_MAX_ITEMS]
  );
  return result.changes;
}

/** §13.2 「rejected suggestion cooldown — 30 天」. */
async function sweepDeclinedSuggestions(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number
): Promise<number> {
  const result = await db.runAsync(
    'DELETE FROM declined_suggestions WHERE profile_key = ? AND declined_at < ?',
    [profileKey, now - DECLINED_SUGGESTION_MAX_AGE_MS]
  );
  return result.changes;
}

/** See `DEVICE_IMPORT_MAX_AGE_MS`. Measured on the post's clock, like the fetcher's own cut-off. */
async function sweepDeviceImports(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number
): Promise<number> {
  const result = await db.runAsync(
    'DELETE FROM device_imports WHERE profile_key = ? AND created_at < ?',
    [profileKey, now - DEVICE_IMPORT_MAX_AGE_MS]
  );
  return result.changes;
}

/**
 * Delivery reasons whose candidate is gone.
 *
 * The only table swept as a dependant, and deliberately the only one. History,
 * embeddings and inbox items all outlive the candidate row on purpose:
 *
 * - **history** has its own 7-day bound, and that is the point — a post that
 *   aged out of the 48-hour window and gets re-supplied must not come back as
 *   if it were new. §8.5: 已顯示 history 不倒帶;
 * - **embeddings** have their own 1000-row LRU, and keeping one costs a row
 *   while recomputing it costs a model run;
 * - **inbox items** are a 30-day record of what was surfaced, not a view of the
 *   reservoir. They are removed when the post is *withdrawn* (§15.2), which is
 *   `removePosts()`, not when it simply ages out.
 *
 * A reason has none of that: it is meaningless without its candidate and
 * nothing else bounds it.
 */
async function pruneOrphanReasons(db: AlgorithmDatabase, profileKey: string): Promise<void> {
  await db.runAsync(
    `DELETE FROM candidate_reasons
     WHERE profile_key = ?
       AND post_id NOT IN (SELECT post_id FROM candidates WHERE profile_key = ?)`,
    [profileKey, profileKey]
  );
}
