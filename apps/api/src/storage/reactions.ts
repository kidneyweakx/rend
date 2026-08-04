// 🧋 / 🫠 / ☁️ — one row per (post, person).
//
// There is no counter anywhere. Counts are aggregated off these rows by the
// same query that fetches the page (`getPostsForViewer` in `posts.ts`), which
// is exact by construction and has no cache to reconcile. Reacting twice writes
// the same primary key again, so both directions stay idempotent.
//
// This file is what is left once that join exists: the write path, and the
// single-post read the reaction route and the post detail screen need.

import type { ReactionCounts, ReactionKind } from '@repo/core';
import { emptyReactionCounts, isReactionKind } from '@repo/core';
import type { Store } from './store';

export interface PostReactions {
  counts: ReactionCounts;
  /** The caller's own reaction, or `null`. */
  viewer: ReactionKind | null;
}

export function emptyPostReactions(): PostReactions {
  return { counts: emptyReactionCounts(), viewer: null };
}

/**
 * The aggregate half of the page query, as a fragment.
 *
 * Lives here rather than inline in `posts.ts` so the columns the reader parses
 * and the SQL that produces them cannot drift. `?` is the viewer id, and it
 * binds before the post ids.
 */
export const REACTION_AGGREGATE =
  `COALESCE(SUM(r.kind = 'sip'), 0)   AS sip,` +
  ` COALESCE(SUM(r.kind = 'melt'), 0)  AS melt,` +
  ` COALESCE(SUM(r.kind = 'drift'), 0) AS drift,` +
  // At most one row can match, because (post_id, user_id) is the primary key —
  // so MAX is just "the one, if there is one". A guest binds null here, which
  // matches nothing and yields null, with no special case needed.
  ` MAX(CASE WHEN r.user_id = ? THEN r.kind END) AS viewer_kind`;

export const REACTION_JOIN = 'LEFT JOIN reactions r ON r.post_id = p.id';

export interface ReactionColumns {
  sip: number;
  melt: number;
  drift: number;
  viewer_kind: string | null;
}

export function toPostReactions(row: ReactionColumns): PostReactions {
  return {
    counts: { sip: row.sip, melt: row.melt, drift: row.drift },
    viewer: isReactionKind(row.viewer_kind) ? row.viewer_kind : null,
  };
}

/**
 * `viewerId` is null for a guest: the counts are public and still read, but
 * there is nobody whose own reaction could be highlighted.
 */
export async function readReactions(
  store: Store,
  postId: string,
  viewerId: string | null
): Promise<PostReactions> {
  const row = await store.db
    .prepare(
      `SELECT COALESCE(SUM(kind = 'sip'), 0)   AS sip,
              COALESCE(SUM(kind = 'melt'), 0)  AS melt,
              COALESCE(SUM(kind = 'drift'), 0) AS drift,
              MAX(CASE WHEN user_id = ?2 THEN kind END) AS viewer_kind
       FROM reactions WHERE post_id = ?1`
    )
    .bind(postId, viewerId)
    .first<ReactionColumns>();
  return row ? toPostReactions(row) : emptyPostReactions();
}

export async function readReactionsFor(
  store: Store,
  postIds: readonly string[],
  viewerId: string | null
): Promise<Map<string, PostReactions>> {
  if (postIds.length === 0) return new Map();

  const placeholders = postIds.map(() => '?').join(', ');
  const { results } = await store.db
    .prepare(
      `SELECT post_id,
              COALESCE(SUM(kind = 'sip'), 0)   AS sip,
              COALESCE(SUM(kind = 'melt'), 0)  AS melt,
              COALESCE(SUM(kind = 'drift'), 0) AS drift,
              MAX(CASE WHEN user_id = ? THEN kind END) AS viewer_kind
       FROM reactions WHERE post_id IN (${placeholders})
       GROUP BY post_id`
    )
    .bind(viewerId, ...postIds)
    .all<ReactionColumns & { post_id: string }>();

  const byId = new Map(results.map((row) => [row.post_id, toPostReactions(row)]));
  // A post nobody reacted to has no rows, so it needs the empty value rather
  // than being absent — the card has to render three zeros, not nothing.
  for (const id of postIds) if (!byId.has(id)) byId.set(id, emptyPostReactions());
  return byId;
}

/** `kind: null` takes the caller's reaction back. Both directions are idempotent. */
export async function setReaction(
  store: Store,
  postId: string,
  userId: string,
  kind: ReactionKind | null
): Promise<void> {
  if (kind === null) {
    await store.db
      .prepare('DELETE FROM reactions WHERE post_id = ? AND user_id = ?')
      .bind(postId, userId)
      .run();
    return;
  }

  await store.db
    .prepare(
      `INSERT INTO reactions (post_id, user_id, kind) VALUES (?, ?, ?)
       ON CONFLICT (post_id, user_id) DO UPDATE SET kind = excluded.kind`
    )
    .bind(postId, userId, kind)
    .run();
}

export async function deleteReactionsFor(store: Store, postId: string): Promise<void> {
  await store.db.prepare('DELETE FROM reactions WHERE post_id = ?').bind(postId).run();
}

/**
 * Both directions at once, for account deletion: every reaction this account
 * left anywhere, and every reaction anyone left on its posts.
 *
 * Has to run *before* the posts are deleted — the subquery is how the second
 * direction is found, and once the rows are gone there is nothing left to join
 * against. Used to be a page-bounded scan of the whole `reactions/` prefix.
 */
export async function deleteReactionsInvolving(store: Store, userId: string): Promise<number> {
  const result = await store.db
    .prepare(
      `DELETE FROM reactions
       WHERE user_id = ?1
          OR post_id IN (SELECT id FROM posts WHERE author_id = ?1)`
    )
    .bind(userId)
    .run();
  return result.meta.changes ?? 0;
}
