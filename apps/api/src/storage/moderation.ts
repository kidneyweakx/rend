// Reports and blocks are relational metadata in D1. Both remain idempotent by
// primary key: reporting or blocking twice writes the same row and changes
// nothing. That database constraint is the moderation boundary which makes
// "three reports" mean three distinct people rather than three requests.

import type { ReportReason } from '@repo/core';
import type { Store } from './store';

export interface StoredReport {
  postId: string;
  reporterId: string;
  reason: ReportReason;
  note: string | null;
  createdAt: number;
}

export async function putReport(store: Store, report: StoredReport): Promise<void> {
  await store.db
    .prepare(
      `INSERT INTO reports (post_id, reporter_id, reason, note, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (post_id, reporter_id) DO NOTHING`
    )
    .bind(report.postId, report.reporterId, report.reason, report.note, report.createdAt)
    .run();
}

/** Distinct people who reported this post. One row each, so this is just a count. */
export async function countReporters(store: Store, postId: string): Promise<number> {
  const row = await store.db
    .prepare('SELECT COUNT(*) AS n FROM reports WHERE post_id = ?')
    .bind(postId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Record one report and apply the automatic-hide gate in the same D1 batch.
 *
 * The threshold reads the rows themselves instead of maintaining a counter
 * beside them. A duplicate insert therefore cannot increment anything, and
 * the number used to hide is always the same truth the operator later reads.
 */
export async function putReportAndMaybeHide(
  store: Store,
  report: StoredReport,
  threshold: number,
  hiddenAt: number
): Promise<boolean> {
  await store.db.batch([
    store.db
      .prepare(
        `INSERT INTO reports (post_id, reporter_id, reason, note, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (post_id, reporter_id) DO NOTHING`
      )
      .bind(report.postId, report.reporterId, report.reason, report.note, report.createdAt),
    store.db
      .prepare(
        `UPDATE posts SET hidden_at = ?1
         WHERE id = ?2
           AND hidden_at IS NULL
           AND (SELECT COUNT(*) FROM reports WHERE post_id = ?2) >= ?3`
      )
      .bind(hiddenAt, report.postId, threshold),
  ]);

  const row = await store.db
    .prepare('SELECT hidden_at FROM posts WHERE id = ?')
    .bind(report.postId)
    .first<{ hidden_at: number | null }>();
  return row?.hidden_at !== null && row?.hidden_at !== undefined;
}

/**
 * Why a post was reported, for the operator deciding what to do about it.
 *
 * Reporter ids are deliberately dropped. Judging the content does not need to
 * know who objected, and one row per person per post already guarantees that a
 * count of three means three different people — which is the only thing the
 * identities would have been used to establish.
 */
export interface ReportDetail {
  reason: ReportReason;
  note: string | null;
  createdAt: number;
}

export async function listReportsFor(store: Store, postId: string): Promise<ReportDetail[]> {
  const { results } = await store.db
    .prepare(
      `SELECT reason, note, created_at
       FROM reports
       WHERE post_id = ?
       ORDER BY created_at`
    )
    .bind(postId)
    .all<{ reason: ReportReason; note: string | null; created_at: number }>();
  return results.map((row) => ({
    reason: row.reason,
    note: row.note,
    createdAt: row.created_at,
  }));
}

export async function deleteReportsFor(store: Store, postId: string): Promise<void> {
  await store.db.prepare('DELETE FROM reports WHERE post_id = ?').bind(postId).run();
}

/**
 * Reports filed by this account, plus reports attached to posts it authored.
 *
 * Reports on authored posts are counted here and removed later by the post
 * cascade. Reports the account filed elsewhere must be deleted explicitly.
 */
export async function deleteReportsInvolving(store: Store, userId: string): Promise<number> {
  const counted = await store.db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM reports r
       WHERE r.reporter_id = ?1
          OR EXISTS (
               SELECT 1 FROM posts p
               WHERE p.id = r.post_id AND p.author_id = ?1
             )`
    )
    .bind(userId)
    .first<{ n: number }>();

  await store.db.prepare('DELETE FROM reports WHERE reporter_id = ?').bind(userId).run();
  return counted?.n ?? 0;
}

export async function blockUser(
  store: Store,
  blockerId: string,
  blockedId: string,
  now: number
): Promise<void> {
  await store.db
    .prepare(
      `INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)
       ON CONFLICT (blocker_id, blocked_id) DO NOTHING`
    )
    .bind(blockerId, blockedId, now)
    .run();
}

export async function unblockUser(
  store: Store,
  blockerId: string,
  blockedId: string
): Promise<void> {
  await store.db
    .prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
    .bind(blockerId, blockedId)
    .run();
}

export interface StoredBlock {
  blockedId: string;
  blockedAt: number;
}

/** The 封鎖名單 screen. Newest first, because that is the one you just added. */
export async function listBlocks(store: Store, blockerId: string): Promise<StoredBlock[]> {
  const { results } = await store.db
    .prepare(
      'SELECT blocked_id, created_at FROM blocks WHERE blocker_id = ? ORDER BY created_at DESC'
    )
    .bind(blockerId)
    .all<{ blocked_id: string; created_at: number }>();
  return results.map((row) => ({ blockedId: row.blocked_id, blockedAt: row.created_at }));
}

/**
 * The viewer's block list, or an empty one for a guest.
 *
 * The main feed does not call this: its candidate query carries the block list
 * as a subquery, which is cheaper and is what makes a block unskippable. This
 * is for the lists whose candidates do not come from `posts` — a topic page and
 * a 聯邦來源 page both start from link objects that carry no author, so the
 * author is not known until the bodies are read and the filter has to happen
 * after. A shorter page is the right outcome there; padding it would mean
 * serving somebody the person they blocked.
 *
 * A guest has nobody blocked — not "we could not find out" — so this answers
 * without a query rather than spending one to learn nothing.
 */
export async function blockedIdsFor(
  store: Store,
  viewerId: string | null
): Promise<Set<string>> {
  if (!viewerId) return new Set();
  return listBlockedIds(store, viewerId);
}

export async function listBlockedIds(store: Store, blockerId: string): Promise<Set<string>> {
  const { results } = await store.db
    .prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?')
    .bind(blockerId)
    .all<{ blocked_id: string }>();
  return new Set(results.map((row) => row.blocked_id));
}

/**
 * Every block *by* this account, and every block *of* it. For deletion.
 *
 * Both directions, because leaving one behind would keep silencing somebody on
 * behalf of an account that no longer exists.
 */
export async function deleteBlocksInvolving(store: Store, userId: string): Promise<number> {
  const result = await store.db
    .prepare('DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?')
    .bind(userId, userId)
    .run();
  return result.meta.changes ?? 0;
}
