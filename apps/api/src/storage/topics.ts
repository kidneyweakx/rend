// Topic links: `topics/<topic>/<postId>` → a zero-byte object whose
// customMetadata carries what the ranker and the directory need.
//
// The post id already starts with an inverted timestamp, so within one topic
// R2's lexicographic listing is newest-first for free — same trick as the main
// feed, no per-topic index object to keep in sync.
//
// The directory reads the whole `topics/` prefix in one list *without* a
// delimiter and groups in memory. One call gives every topic and every link's
// heat and timestamp, instead of one call per topic. It is bounded (see
// `MAX_DIRECTORY_LIST_CALLS`) and reports `sampled: true` when it stopped early
// — a directory that quietly truncated would be claiming to have counted things
// it never read.

import type { PostCategory, TopicSummary } from '@repo/core';
import { isPostCategory } from '@repo/core';

export const TOPICS_PREFIX = 'topics/';

/** 3 × 1000 links. Past that the directory says it sampled. */
const MAX_DIRECTORY_LIST_CALLS = 3;

export function topicPrefix(topic: string): string {
  return `${TOPICS_PREFIX}${topic}/`;
}

export function topicLinkKey(topic: string, postId: string): string {
  return `${topicPrefix(topic)}${postId}`;
}

/** `topics/宵夜/0821…-ab12` → `{ topic: '宵夜', postId: '0821…-ab12' }` */
export function parseTopicLinkKey(key: string): { topic: string; postId: string } | null {
  if (!key.startsWith(TOPICS_PREFIX)) return null;
  const rest = key.slice(TOPICS_PREFIX.length);
  const slash = rest.lastIndexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  return { topic: rest.slice(0, slash), postId: rest.slice(slash + 1) };
}

export interface TopicLinkMeta {
  heat: number;
  category: PostCategory;
  createdAt: number;
  /** 暴力模式 content — see `StoredPost.raw`. Absent on links written before it existed. */
  raw?: boolean;
}

function readLinkMeta(meta: Record<string, string> | undefined): TopicLinkMeta | null {
  if (!meta) return null;
  const heat = Number.parseFloat(meta.h ?? '');
  const createdAt = Number.parseInt(meta.t ?? '', 10);
  const category = meta.c;
  if (!isPostCategory(category)) return null;
  if (!Number.isFinite(heat) || !Number.isFinite(createdAt)) return null;
  return { heat, category, createdAt, raw: meta.r === '1' };
}

export async function linkTopics(
  bucket: R2Bucket,
  postId: string,
  topics: readonly string[],
  meta: TopicLinkMeta
): Promise<void> {
  const customMetadata: Record<string, string> = {
    h: meta.heat.toFixed(3),
    c: meta.category,
    t: String(meta.createdAt),
  };
  // Carried onto the link too, so a topic page can drop uncooled posts from the
  // same `list()` that ranks them — without this, 暴力模式 content would be
  // hidden from the feed and reachable through any tag it happened to carry.
  if (meta.raw) customMetadata.r = '1';
  await Promise.all(
    topics.map((topic) => bucket.put(topicLinkKey(topic, postId), '', { customMetadata }))
  );
}

export async function unlinkTopics(
  bucket: R2Bucket,
  postId: string,
  topics: readonly string[]
): Promise<void> {
  if (topics.length === 0) return;
  await bucket.delete(topics.map((topic) => topicLinkKey(topic, postId)));
}

export interface TopicPostWindow {
  postIds: string[];
  metas: Map<string, TopicLinkMeta>;
  nextCursor: string | null;
}

/** Newest-first post ids inside one topic, with the metadata needed to rank them. */
export async function listTopicPosts(
  bucket: R2Bucket,
  topic: string,
  wanted: number,
  cursor?: string,
  { includeRaw = false }: { includeRaw?: boolean } = {}
): Promise<TopicPostWindow> {
  const listed: R2Objects = await bucket.list({
    prefix: topicPrefix(topic),
    limit: Math.min(1000, Math.max(1, wanted)),
    cursor,
    include: ['customMetadata'],
  });

  const postIds: string[] = [];
  const metas = new Map<string, TopicLinkMeta>();

  for (const object of listed.objects) {
    const parsed = parseTopicLinkKey(object.key);
    const meta = readLinkMeta(object.customMetadata);
    if (!parsed || !meta) continue;
    // Default-deny, same as the feed's candidate scan.
    if (meta.raw && !includeRaw) continue;
    postIds.push(parsed.postId);
    metas.set(parsed.postId, meta);
  }

  return { postIds, metas, nextCursor: listed.truncated ? listed.cursor : null };
}

export interface TopicDirectory {
  summaries: TopicSummary[];
  /** True when the scan stopped before reading every link. */
  sampled: boolean;
}

/**
 * Every topic, with softness computed from the links actually read.
 *
 * Sorted by softness descending, then by recency — deliberately never by post
 * count. See the note at the top of `packages/core/src/topics.ts`.
 */
export async function readTopicDirectory(bucket: R2Bucket): Promise<TopicDirectory> {
  const counts = new Map<string, { posts: number; heatSum: number; lastPostAt: number }>();
  let cursor: string | undefined;
  let calls = 0;
  let sampled = false;

  do {
    const listed: R2Objects = await bucket.list({
      prefix: TOPICS_PREFIX,
      limit: 1000,
      cursor,
      include: ['customMetadata'],
    });
    calls += 1;

    for (const object of listed.objects) {
      const parsed = parseTopicLinkKey(object.key);
      const meta = readLinkMeta(object.customMetadata);
      if (!parsed || !meta) continue;

      const entry = counts.get(parsed.topic) ?? { posts: 0, heatSum: 0, lastPostAt: 0 };
      entry.posts += 1;
      entry.heatSum += meta.heat;
      entry.lastPostAt = Math.max(entry.lastPostAt, meta.createdAt);
      counts.set(parsed.topic, entry);
    }

    cursor = listed.truncated ? listed.cursor : undefined;
    if (cursor && calls >= MAX_DIRECTORY_LIST_CALLS) {
      sampled = true;
      break;
    }
  } while (cursor);

  const summaries: TopicSummary[] = [...counts.entries()].map(([name, entry]) => ({
    name,
    postCount: entry.posts,
    sampled,
    softness: Math.round((1 - entry.heatSum / entry.posts) * 1000) / 1000,
    lastPostAt: entry.lastPostAt,
  }));

  summaries.sort(
    (a, b) => b.softness - a.softness || b.lastPostAt - a.lastPostAt || a.name.localeCompare(b.name)
  );

  return { summaries, sampled };
}
