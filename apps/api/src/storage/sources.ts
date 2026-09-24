// Subscribed federated sources and the accounts that requested them.
//
// Both sides are queried relationally: the app lists one account's sources,
// the scheduler orders the whole registry by staleness, and unsubscribe asks
// whether anybody remains. They therefore live in D1; imported post bodies stay
// in R2 while `post_sources` supplies the authoritative per-source post index.

import type { PostCategory, SourceProblem, SourceRef } from '@repo/core';
import {
  formatSource,
  isPostCategory,
  isTransientProblem,
  parseSourceId,
  sourceId,
} from '@repo/core';
import { listSourcePostIds } from './posts';
import type { Store } from './store';

export interface StoredSource {
  id: string;
  ref: SourceRef;
  /** First registration declares the shared category for every subscriber. */
  category: PostCategory;
  addedAt: number;
  lastRunAt: number | null;
  lastImported: number | null;
  lastProblem: SourceProblem | null;
}

interface SourceRow {
  id: string;
  category: string;
  added_at: number;
  last_run_at: number | null;
  last_imported: number | null;
  last_problem: SourceProblem | null;
}

function fromRow(row: SourceRow): StoredSource | null {
  const ref = parseSourceId(row.id);
  if (!ref || !isPostCategory(row.category)) return null;
  return {
    id: row.id,
    ref,
    category: row.category,
    addedAt: row.added_at,
    lastRunAt: row.last_run_at,
    lastImported: row.last_imported,
    lastProblem: row.last_problem,
  };
}

const SOURCE_COLUMNS = 'id, category, added_at, last_run_at, last_imported, last_problem';

export async function getSource(store: Store, id: string): Promise<StoredSource | null> {
  const row = await store.db
    .prepare(`SELECT ${SOURCE_COLUMNS} FROM sources WHERE id = ?`)
    .bind(id)
    .first<SourceRow>();
  return row ? fromRow(row) : null;
}

/**
 * Register once. `DO NOTHING` is the concurrency boundary: whichever insert
 * commits first declares the category, and every later subscriber reads that
 * standing row instead of overwriting it.
 */
export async function registerSource(
  store: Store,
  ref: SourceRef,
  category: PostCategory,
  now: number
): Promise<StoredSource> {
  const id = sourceId(ref);
  await store.db
    .prepare(
      `INSERT INTO sources
         (id, category, added_at, last_run_at, last_imported, last_problem)
       VALUES (?, ?, ?, NULL, NULL, NULL)
       ON CONFLICT (id) DO NOTHING`
    )
    .bind(id, category, now)
    .run();

  const standing = await getSource(store, id);
  if (!standing) throw new Error(`Source registration disappeared: ${id}`);
  return standing;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** First wait after a transient failure: one cron interval. */
export const BACKOFF_TRANSIENT_BASE_MS = 15 * MINUTE;
/** A host that has been down or refusing us for hours is asked four times a day, not less. */
export const BACKOFF_TRANSIENT_CAP_MS = 6 * HOUR;
/**
 * `auth_required`, `not_found`, `unsupported`: the server gave a real answer
 * and it was no. Asking again in fifteen minutes will not change a config
 * decision or bring an account back; once a day notices when it does.
 */
export const BACKOFF_PERMANENT_MS = 24 * HOUR;

/**
 * How long to leave a source alone after its `failures`-th consecutive failure.
 *
 * Transient (`unreachable` — timeout, 429, 5xx) doubles from 15 minutes to a
 * 6-hour ceiling: a rate limit is the host asking us to slow down, and the
 * worst response to one is to come straight back. Anything else is a refusal
 * that retrying will not fix, so it waits a day. `empty` is not a failure and
 * never reaches here.
 */
export function backoffFor(problem: SourceProblem, failures: number): number {
  if (!isTransientProblem(problem)) return BACKOFF_PERMANENT_MS;
  const exponent = Math.max(0, Math.min(failures - 1, 16));
  return Math.min(BACKOFF_TRANSIENT_CAP_MS, BACKOFF_TRANSIENT_BASE_MS * 2 ** exponent);
}

/**
 * Record exactly how the last fetch went for UI and scheduling.
 *
 * `failed` is whether the read itself failed, which is not the same as
 * `problem` being set: `empty` is a successful read that found nothing, and
 * resets the backoff like any other success. A failure sets `retry_after` from
 * the failure count *including this one*, read and written in one statement so
 * two overlapping runs cannot both compute from the same stale count.
 */
export async function recordSourceRun(
  store: Store,
  id: string,
  result: { imported: number; problem: SourceProblem | null; failed?: boolean },
  now: number
): Promise<void> {
  if (!result.failed || !result.problem) {
    await store.db
      .prepare(
        `UPDATE sources
         SET last_run_at = ?, last_imported = ?, last_problem = ?,
             consecutive_failures = 0, retry_after = 0
         WHERE id = ?`
      )
      .bind(now, result.imported, result.problem, id)
      .run();
    return;
  }

  const problem = result.problem;
  const row = await store.db
    .prepare(
      `UPDATE sources
       SET last_run_at = ?1, last_imported = ?2, last_problem = ?3,
           consecutive_failures = consecutive_failures + 1
       WHERE id = ?4
       RETURNING consecutive_failures`
    )
    .bind(now, result.imported, problem, id)
    .first<{ consecutive_failures: number }>();
  if (!row) return;

  await store.db
    .prepare('UPDATE sources SET retry_after = ? WHERE id = ?')
    .bind(now + backoffFor(problem, row.consecutive_failures), id)
    .run();
}

export async function subscribe(
  store: Store,
  userId: string,
  ref: SourceRef,
  category: PostCategory,
  now: number
): Promise<StoredSource> {
  const source = await registerSource(store, ref, category, now);
  await store.db
    .prepare(
      `INSERT INTO source_subscriptions (user_id, source_id)
       VALUES (?, ?)
       ON CONFLICT (user_id, source_id) DO NOTHING`
    )
    .bind(userId, source.id)
    .run();
  return source;
}

/** Drop the registry row too when this was its final subscriber. */
export async function unsubscribe(store: Store, userId: string, id: string): Promise<void> {
  await store.db.batch([
    store.db
      .prepare('DELETE FROM source_subscriptions WHERE user_id = ? AND source_id = ?')
      .bind(userId, id),
    store.db
      .prepare(
        `DELETE FROM sources
         WHERE id = ?
           AND NOT EXISTS (
             SELECT 1 FROM source_subscriptions WHERE source_id = ?
           )`
      )
      .bind(id, id),
  ]);
}

/** Everything one account subscribes to. Bounded by {@link MAX_SUBSCRIPTIONS}. */
export async function listSubscriptions(store: Store, userId: string): Promise<StoredSource[]> {
  const { results } = await store.db
    .prepare(
      `SELECT ${SOURCE_COLUMNS.split(', ')
        .map((column) => `s.${column}`)
        .join(', ')}
       FROM source_subscriptions ss
       JOIN sources s ON s.id = ss.source_id
       WHERE ss.user_id = ?
       ORDER BY s.added_at DESC, s.id
       LIMIT ?`
    )
    .bind(userId, MAX_SUBSCRIPTIONS)
    .all<SourceRow>();
  return results.flatMap((row) => {
    const source = fromRow(row);
    return source ? [source] : [];
  });
}

export async function isSubscribed(store: Store, userId: string, id: string): Promise<boolean> {
  const row = await store.db
    .prepare(
      `SELECT 1 AS found FROM source_subscriptions
       WHERE user_id = ? AND source_id = ?`
    )
    .bind(userId, id)
    .first<{ found: number }>();
  return row !== null;
}

export async function countSubscriptions(store: Store, userId: string): Promise<number> {
  const row = await store.db
    .prepare('SELECT COUNT(*) AS n FROM source_subscriptions WHERE user_id = ?')
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * A ceiling rather than a business rule: every source spends shared cron and
 * outbound-request budget, even when the person who added it is not online.
 */
export const MAX_SUBSCRIPTIONS = 50;

export interface ScheduledSource extends StoredSource {
  label: string;
}

/**
 * How far past the budget `dueSources` looks for sources on hosts it has not
 * already picked. Bounded, so a registry dominated by one host costs a few more
 * rows rather than a scan — the rest simply wait for the next round.
 */
const DUE_LOOKAHEAD = 4;

/**
 * Registered sources most overdue for a run; never-run entries come first.
 *
 * Two things keep a source out even when it is overdue:
 *
 *   - its backoff (`retry_after`) has not expired — see {@link backoffFor};
 *   - another source on the same host was already picked this round, or the
 *     caller says that host is taken (`busyHosts`, the operator's own sources).
 *     matters.town blocks bursts, and twelve subscriptions to twelve Matters
 *     authors would otherwise be twelve back-to-back reads of one server — each
 *     of which is already three or four requests. One per host per round
 *     spreads them across rounds instead; the skipped ones stay the stalest
 *     and go first next time, so nobody starves.
 */
export async function dueSources(
  store: Store,
  wanted: number,
  { now = Date.now(), busyHosts = [] }: { now?: number; busyHosts?: readonly string[] } = {}
): Promise<ScheduledSource[]> {
  if (wanted <= 0) return [];
  const { results } = await store.db
    .prepare(
      `SELECT ${SOURCE_COLUMNS}
       FROM sources
       WHERE retry_after <= ?
       ORDER BY COALESCE(last_run_at, 0), id
       LIMIT ?`
    )
    .bind(now, wanted * DUE_LOOKAHEAD)
    .all<SourceRow>();

  const hosts = new Set(busyHosts.map((host) => host.toLowerCase()));
  const picked: ScheduledSource[] = [];
  for (const row of results) {
    if (picked.length >= wanted) break;
    const source = fromRow(row);
    if (!source) continue;
    const host = source.ref.host.toLowerCase();
    if (hosts.has(host)) continue;
    hosts.add(host);
    picked.push({ ...source, label: formatSource(source.ref) });
  }
  return picked;
}

/** Total registrations, used for honest scheduler backlog copy. */
export async function countSources(store: Store): Promise<number> {
  const row = await store.db.prepare('SELECT COUNT(*) AS n FROM sources').first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * The registry split the way the scheduler's log has to report it: sources
 * resting on a backoff are not the same as sources that were due and did not
 * fit, and folding them into one `deferred` number would make a host outage
 * look like a budget problem, or the other way round.
 */
export async function countSourceBacklog(
  store: Store,
  now: number
): Promise<{ registered: number; backingOff: number }> {
  const row = await store.db
    .prepare(
      `SELECT COUNT(*) AS registered,
              COALESCE(SUM(CASE WHEN retry_after > ? THEN 1 ELSE 0 END), 0) AS backing_off
       FROM sources`
    )
    .bind(now)
    .first<{ registered: number; backing_off: number }>();
  return { registered: row?.registered ?? 0, backingOff: row?.backing_off ?? 0 };
}

export interface SourcePostWindow {
  postIds: string[];
  nextCursor: string | null;
}

/** One source's imported posts, newest first. */
export async function listSourcePosts(
  store: Store,
  id: string,
  wanted: number,
  cursor?: string
): Promise<SourcePostWindow> {
  return listSourcePostIds(store, id, wanted, cursor);
}

/**
 * How many posts each of these sources has brought in.
 *
 * One query for the whole list rather than one per source, and exact rather
 * than estimated — `post_sources_source` indexes exactly this. Hidden and uncooled
 * posts are excluded because the count sits next to a row you can tap, and it
 * should match what tapping it shows.
 *
 * A source with no posts is absent from the map, so callers default to 0 —
 * which is a true count, not a missing one.
 */
export async function countPostsBySource(
  store: Store,
  ids: readonly string[]
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();

  const placeholders = ids.map(() => '?').join(', ');
  const { results } = await store.db
    .prepare(
      `SELECT ps.source_id, COUNT(*) AS n
       FROM post_sources ps
       JOIN posts p ON p.id = ps.post_id
       WHERE ps.source_id IN (${placeholders}) AND p.hidden_at IS NULL AND p.raw = 0
       GROUP BY ps.source_id`
    )
    .bind(...ids)
    .all<{ source_id: string; n: number }>();

  return new Map(results.map((row) => [row.source_id, row.n]));
}

/**
 * Drop every subscription for account deletion, then remove registrations
 * nobody holds. D1 has no scan page to truncate.
 */
export async function forgetSubscriptions(store: Store, userId: string): Promise<number> {
  const count = await countSubscriptions(store, userId);
  await store.db.batch([
    store.db.prepare('DELETE FROM source_subscriptions WHERE user_id = ?').bind(userId),
    store.db.prepare(
      `DELETE FROM sources
       WHERE NOT EXISTS (
         SELECT 1 FROM source_subscriptions ss WHERE ss.source_id = sources.id
       )`
    ),
  ]);
  return count;
}
