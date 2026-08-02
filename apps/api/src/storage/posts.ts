import type { HeatReport, PostCategory } from '@repo/core';
import { isPostCategory } from '@repo/core';
import { POSTS_PREFIX, newPostId, postIdFromKey, postKey } from './keys';

/** What actually sits in R2 under `posts/<id>.json`. */
export interface StoredPost {
  id: string;
  authorId: string;
  /** Already cooled — this is what the feed renders. */
  text: string;
  /** What the author typed, when they let us keep it. */
  originalText: string | null;
  category: PostCategory;
  /** Heat of `text`, i.e. what is left after softening. */
  heat: HeatReport;
  softenedBy: 'none' | 'rules' | 'gemini-flash';
  createdAt: number;
}

/**
 * The ranking inputs, duplicated into R2 customMetadata.
 *
 * This is the whole point of the layout: one `list()` returns enough to rank a
 * window of a few hundred posts, and only the page that survives ranking gets
 * fetched. Keys are single letters because customMetadata counts against the
 * object's metadata size budget.
 */
interface PostMeta {
  /** category */ c: string;
  /** heat score */ h: string;
  /** authorId */ a: string;
  /** createdAt */ t: string;
}

export interface PostCandidate {
  id: string;
  category: PostCategory;
  heat: number;
  authorId: string;
  createdAt: number;
}

function toMeta(post: StoredPost): Record<string, string> {
  const meta: PostMeta = {
    c: post.category,
    h: post.heat.score.toFixed(3),
    a: post.authorId,
    t: String(post.createdAt),
  };
  return meta as unknown as Record<string, string>;
}

function toCandidate(id: string, meta: Record<string, string> | undefined): PostCandidate | null {
  if (!meta) return null;
  const category = meta.c;
  const authorId = meta.a;
  const heat = Number.parseFloat(meta.h ?? '');
  const createdAt = Number.parseInt(meta.t ?? '', 10);
  if (!isPostCategory(category) || !authorId) return null;
  if (!Number.isFinite(heat) || !Number.isFinite(createdAt)) return null;
  return { id, category, heat, authorId, createdAt };
}

export async function putPost(bucket: R2Bucket, post: StoredPost): Promise<void> {
  await bucket.put(postKey(post.id), JSON.stringify(post), {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: toMeta(post),
  });
}

export async function getPost(bucket: R2Bucket, postId: string): Promise<StoredPost | null> {
  const object = await bucket.get(postKey(postId));
  if (!object) return null;
  return (await object.json()) as StoredPost;
}

export async function getPosts(bucket: R2Bucket, ids: readonly string[]): Promise<StoredPost[]> {
  const settled = await Promise.all(ids.map((id) => getPost(bucket, id)));
  return settled.filter((post): post is StoredPost => post !== null);
}

export async function deletePost(bucket: R2Bucket, postId: string): Promise<void> {
  await bucket.delete(postKey(postId));
}

export function createPostId(createdAt: number): string {
  return newPostId(createdAt);
}

export interface CandidateWindow {
  candidates: PostCandidate[];
  /** Feed this back as `cursor` to continue. `null` when the archive is exhausted. */
  nextCursor: string | null;
}

/**
 * Read a window of the newest posts, metadata only.
 *
 * `wanted` is a candidate count, not a page size: the ranker needs more
 * candidates than it returns, and night-snack mode discards most of them.
 */
export async function listCandidates(
  bucket: R2Bucket,
  wanted: number,
  cursor?: string
): Promise<CandidateWindow> {
  const candidates: PostCandidate[] = [];
  let nextCursor: string | null = cursor ?? null;
  let truncated = true;
  let calls = 0;

  // Bounded: a feed request must not turn into an unbounded R2 scan.
  while (truncated && candidates.length < wanted && calls < 4) {
    const listed: R2Objects = await bucket.list({
      prefix: POSTS_PREFIX,
      limit: Math.min(1000, wanted - candidates.length + 50),
      cursor: nextCursor ?? undefined,
      include: ['customMetadata'],
    });
    calls += 1;

    for (const object of listed.objects) {
      const id = postIdFromKey(object.key);
      if (!id) continue;
      const candidate = toCandidate(id, object.customMetadata);
      if (candidate) candidates.push(candidate);
    }

    truncated = listed.truncated;
    nextCursor = listed.truncated ? listed.cursor : null;
  }

  return { candidates, nextCursor };
}
