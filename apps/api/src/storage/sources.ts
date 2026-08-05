// Subscribed federated sources and the accounts that requested them.
//
// Both sides are queried relationally: the app lists one account's sources,
// the scheduler orders the whole registry by staleness, and unsubscribe asks
// whether anybody remains. They therefore live in D1; imported post bodies stay
// in R2 while `post_sources` supplies the authoritative per-source post index.

import type { PostCategory, SourceProblem, SourceRef } from '@repo/core';
import { formatSource, isPostCategory, parseSourceId, sourceId } from '@repo/core';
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

/** Record exactly how the last fetch went for UI and scheduling. */
export async function recordSourceRun(
  store: Store,
  id: string,
  result: { imported: number; problem: SourceProblem | null },
  now: number
): Promise<void> {
  await store.db
    .prepare(
      `UPDATE sources
       SET last_run_at = ?, last_imported = ?, last_problem = ?
       WHERE id = ?`
    )
    .bind(now, result.imported, result.problem, id)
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

/** Registered sources most overdue for a run; never-run entries come first. */
export async function dueSources(store: Store, wanted: number): Promise<ScheduledSource[]> {
  const { results } = await store.db
    .prepare(
      `SELECT ${SOURCE_COLUMNS}
       FROM sources
       ORDER BY COALESCE(last_run_at, 0), id
       LIMIT ?`
    )
    .bind(wanted)
    .all<SourceRow>();

  return results.flatMap((row) => {
    const source = fromRow(row);
    return source ? [{ ...source, label: formatSource(source.ref) }] : [];
  });
}

/** Total registrations, used for honest scheduler backlog copy. */
export async function countSources(store: Store): Promise<number> {
  const row = await store.db.prepare('SELECT COUNT(*) AS n FROM sources').first<{ n: number }>();
  return row?.n ?? 0;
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
