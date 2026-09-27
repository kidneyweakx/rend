// Topic links are relational metadata: requests group, sort, filter and page
// them, so they live in D1 beside the post index rather than as R2 object keys.
// `putPost` owns writes and post deletion cascades them; this module is the read
// side only, which removes the old requirement that every caller remember a
// second write or cleanup step.

import type { PostCategory, TopicSummary } from '@repo/core';
import { isPostCategory } from '@repo/core';
import type { Store } from './store';

export interface TopicLinkMeta {
  heat: number;
  category: PostCategory;
  createdAt: number;
  /** 暴力模式 content — see `StoredPost.raw`. */
  raw?: boolean;
}

interface TopicPostRow {
  id: string;
  category: string;
  heat: number;
  created_at: number;
  raw: number;
}

export interface TopicPostWindow {
  postIds: string[];
  metas: Map<string, TopicLinkMeta>;
  nextCursor: string | null;
}

/**
 * Newest-first post ids inside one topic, with their index metadata.
 *
 * `categories`, when given, restricts the scan to those categories — how the
 * topic route applies 宵夜模式 without reading rows only to drop them. Omitted
 * means every category.
 */
export async function listTopicPosts(
  store: Store,
  topic: string,
  wanted: number,
  cursor?: string,
  {
    includeRaw = false,
    categories,
  }: { includeRaw?: boolean; categories?: readonly PostCategory[] } = {}
): Promise<TopicPostWindow> {
  const { results } = await store.db
    .prepare(
      `SELECT p.id, p.category, p.heat, p.created_at, p.raw
       FROM post_topics pt
       JOIN posts p ON p.id = pt.post_id
       WHERE pt.topic = ?1
         AND p.hidden_at IS NULL
         AND (?2 = 1 OR p.raw = 0)
         AND (?3 IS NULL OR p.id > ?3)
         AND (?5 IS NULL OR p.category IN (SELECT value FROM json_each(?5)))
       ORDER BY p.id
       LIMIT ?4`
    )
    .bind(
      topic,
      includeRaw ? 1 : 0,
      cursor ?? null,
      wanted,
      categories ? JSON.stringify(categories) : null
    )
    .all<TopicPostRow>();

  const metas = new Map<string, TopicLinkMeta>();
  const postIds: string[] = [];
  for (const row of results) {
    if (!isPostCategory(row.category)) continue;
    if (!Number.isFinite(row.heat) || !Number.isFinite(row.created_at)) continue;
    postIds.push(row.id);
    metas.set(row.id, {
      heat: row.heat,
      category: row.category,
      createdAt: row.created_at,
      raw: row.raw === 1,
    });
  }

  return {
    postIds,
    nextCursor: results.length === wanted ? (results.at(-1)?.id ?? null) : null,
    metas,
  };
}

export interface TopicDirectory {
  summaries: TopicSummary[];
  /** D1 groups the complete table, so this is always false. */
  sampled: false;
}

interface TopicSummaryRow {
  name: string;
  post_count: number;
  heat_average: number;
  last_post_at: number;
}

/**
 * Every visible topic, sorted by softness and never by volume.
 *
 * `includeRaw` is default-deny for the same reason as every other 暴力模式
 * read path: forgetting to opt in may hide content, but can never leak it.
 */
export async function readTopicDirectory(
  store: Store,
  { includeRaw = false }: { includeRaw?: boolean } = {}
): Promise<TopicDirectory> {
  const { results } = await store.db
    .prepare(
      `SELECT pt.topic AS name,
              COUNT(*) AS post_count,
              AVG(p.heat) AS heat_average,
              MAX(p.created_at) AS last_post_at
       FROM post_topics pt
       JOIN posts p ON p.id = pt.post_id
       WHERE p.hidden_at IS NULL
         AND (?1 = 1 OR p.raw = 0)
       GROUP BY pt.topic`
    )
    .bind(includeRaw ? 1 : 0)
    .all<TopicSummaryRow>();

  const summaries: TopicSummary[] = results.map((row) => ({
    name: row.name,
    postCount: row.post_count,
    sampled: false,
    softness: Math.round((1 - row.heat_average) * 1000) / 1000,
    lastPostAt: row.last_post_at,
  }));

  summaries.sort(
    (a, b) => b.softness - a.softness || b.lastPostAt - a.lastPostAt || a.name.localeCompare(b.name)
  );
  return { summaries, sampled: false };
}

/** Topic links that disappear when this author's posts are deleted. */
export async function countAuthorTopicLinks(store: Store, userId: string): Promise<number> {
  const row = await store.db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM post_topics pt
       JOIN posts p ON p.id = pt.post_id
       WHERE p.author_id = ?`
    )
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
