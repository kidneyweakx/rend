import type { HeatReport, PostCategory, RemoteOrigin } from '@repo/core';
import { isPostCategory } from '@repo/core';
import {
  POSTS_PREFIX,
  authorLinkKey,
  authorPrefix,
  newPostId,
  parseAuthorLinkKey,
  postIdFromKey,
  postKey,
  sourcePostKey,
} from './keys';

/** What actually sits in R2 under `posts/<id>.json`. */
export interface StoredPost {
  id: string;
  authorId: string;
  /** Already cooled — this is what the feed renders. */
  text: string;
  /**
   * What the author typed, when they let us keep it.
   *
   * Never null on a federated post whose text we changed: we cooled somebody
   * else's words, so the real ones have to stay one tap away.
   */
  originalText: string | null;
  category: PostCategory;
  /** Heat of `text`, i.e. what is left after softening. */
  heat: HeatReport;
  softenedBy: 'none' | 'rules' | 'gemini-flash';
  createdAt: number;
  topics: string[];
  /** Set when the post arrived over ActivityPub rather than from this app. */
  remote?: RemoteOrigin | null;
  /**
   * Which 聯邦來源 pulled this in, when one did.
   *
   * Stored on the post rather than only written as an index entry by the ingest
   * for the same reason authorship is: `putPost` can then write the link
   * itself, so hiding and restoring a post — both of which go back through
   * `putPost` — cannot quietly drop it out of the source list it belongs to.
   */
  sourceId?: string | null;
  /**
   * Imported without being cooled — 暴力模式 content.
   *
   * Only the ingest ever sets this, and only while some account has the mode
   * on. `text` is then the author's real words, `softenedBy` is `'none'`, and
   * `heat` is the genuine (usually hot) reading — nothing here pretends a
   * rewrite happened.
   *
   * Mirrored into customMetadata as `r`, so the feed's candidate scan drops
   * these for everyone else without opening a single object. Same trick as
   * `hiddenAt`, and for a stricter reason: a leak here shows somebody content
   * the whole product exists to not show them.
   */
  raw?: boolean;
  /**
   * When enough distinct people reported this post for it to be pulled pending
   * review. Hidden posts stay in the bucket — the author can still see and
   * delete their own, and the operator needs to be able to read one to decide
   * whether to restore it. They are simply never ranked or searched.
   */
  hiddenAt?: number | null;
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
  const record = meta as unknown as Record<string, string>;
  // On the metadata rather than only in the body, so the candidate scan drops
  // hidden posts during `list()` without opening a single object.
  if (post.hiddenAt) record.x = '1';
  // Same trick for uncooled imports, and the filter that depends on it is the
  // one that must not fail open — see `toCandidate`.
  if (post.raw) record.r = '1';
  return record;
}

function toCandidate(
  id: string,
  meta: Record<string, string> | undefined,
  includeRaw: boolean
): PostCandidate | null {
  if (!meta) return null;
  // Reported into hiding — never a feed, topic or search candidate again unless
  // the operator clears it.
  if (meta.x === '1') return null;
  // 暴力模式 content. Default-deny: the flag has to be explicitly requested by a
  // viewer whose account has the mode on, so a caller that forgets to pass it
  // shows less than it could rather than showing uncooled posts to somebody who
  // never asked for them.
  if (meta.r === '1' && !includeRaw) return null;
  const category = meta.c;
  const authorId = meta.a;
  const heat = Number.parseFloat(meta.h ?? '');
  const createdAt = Number.parseInt(meta.t ?? '', 10);
  if (!isPostCategory(category) || !authorId) return null;
  if (!Number.isFinite(heat) || !Number.isFinite(createdAt)) return null;
  return { id, category, heat, authorId, createdAt };
}

/**
 * Write the post and its author link together.
 *
 * The link is written here rather than by each caller so that no path which
 * creates a post — the composer, the fediverse ingest — can forget it and leave
 * a post that exists in the feed but not in its own author's list. Rewriting the
 * same key is idempotent, so `hidePost` coming back through here is harmless.
 */
export async function putPost(bucket: R2Bucket, post: StoredPost): Promise<void> {
  await Promise.all([
    bucket.put(postKey(post.id), JSON.stringify(post), {
      httpMetadata: { contentType: 'application/json' },
      customMetadata: toMeta(post),
    }),
    // Zero-byte: the id carries the timestamp and the body is one GET away, so
    // there is nothing to duplicate here and nothing to keep in sync.
    bucket.put(authorLinkKey(post.authorId, post.id), ''),
    // Same deal for the 聯邦來源 that pulled it in, when there was one.
    ...(post.sourceId ? [bucket.put(sourcePostKey(post.sourceId, post.id), '')] : []),
  ]);
}

/**
 * Fill in fields that objects written by an older build do not have.
 *
 * R2 holds whatever shape was current when a post was written, so a bare
 * `as StoredPost` is a lie the moment the type gains a field — `post.topics`
 * would be `undefined` and `post.topics.some(...)` would throw at runtime while
 * typechecking clean. Normalising here means the rest of the codebase can trust
 * the type, and this is the only place that has to know about old shapes.
 */
function hydrate(raw: unknown): StoredPost {
  const stored = raw as StoredPost;
  return {
    ...stored,
    topics: Array.isArray(stored.topics) ? stored.topics : [],
    remote: stored.remote ?? null,
    hiddenAt: stored.hiddenAt ?? null,
    sourceId: stored.sourceId ?? null,
    raw: stored.raw === true,
  };
}

/**
 * Pull a post out of circulation. Rewrites the object so its customMetadata
 * carries the flag too, which is what keeps the candidate scan cheap.
 */
export async function hidePost(
  bucket: R2Bucket,
  post: StoredPost,
  now: number
): Promise<StoredPost> {
  const hidden: StoredPost = { ...post, hiddenAt: now };
  await putPost(bucket, hidden);
  return hidden;
}

/** Put a hidden post back into circulation. The inverse of {@link hidePost}. */
export async function restorePost(bucket: R2Bucket, post: StoredPost): Promise<StoredPost> {
  const restored: StoredPost = { ...post, hiddenAt: null };
  await putPost(bucket, restored);
  return restored;
}

export interface HiddenPostWindow {
  postIds: string[];
  /** Feed back as `cursor`. `null` when the archive is exhausted. */
  nextCursor: string | null;
  /**
   * True when the scan stopped on its call budget with objects still unread.
   *
   * Hidden posts are rare and scattered through `posts/`, so a page of them can
   * cost several list calls. The review UI has to say it did not reach the end
   * rather than imply an empty page means an empty queue.
   */
  truncated: boolean;
}

/**
 * Posts that reports pulled from circulation, newest first.
 *
 * The hidden flag is in customMetadata, so this reads no objects — same trick as
 * the feed's candidate scan, in reverse: that one drops `x === '1'`, this one
 * keeps only those.
 */
export async function listHiddenPosts(
  bucket: R2Bucket,
  wanted: number,
  cursor?: string
): Promise<HiddenPostWindow> {
  const postIds: string[] = [];
  let nextCursor: string | null = cursor ?? null;
  let more = true;
  let calls = 0;

  while (more && postIds.length < wanted && calls < MAX_HIDDEN_LIST_CALLS) {
    const listed: R2Objects = await bucket.list({
      prefix: POSTS_PREFIX,
      limit: 1000,
      cursor: nextCursor ?? undefined,
      include: ['customMetadata'],
    });
    calls += 1;

    for (const object of listed.objects) {
      if (object.customMetadata?.x !== '1') continue;
      const id = postIdFromKey(object.key);
      if (id) postIds.push(id);
    }

    more = listed.truncated;
    nextCursor = listed.truncated ? listed.cursor : null;
  }

  return { postIds, nextCursor, truncated: more && postIds.length < wanted };
}

/** 4000 objects scanned per request. Enough to be useful, bounded enough to return. */
const MAX_HIDDEN_LIST_CALLS = 4;

/**
 * How many uncooled posts are in the archive.
 *
 * Counted from customMetadata, so it opens nothing. Returns `null` rather than
 * a partial total when the scan hits its bound — a number that silently means
 * "at least this many" is the kind of confident-looking figure rule 8 exists to
 * stop, and the screen has copy for both cases.
 */
export async function countRawPosts(bucket: R2Bucket): Promise<number | null> {
  let total = 0;
  let cursor: string | undefined;

  for (let call = 0; call < MAX_HIDDEN_LIST_CALLS; call += 1) {
    const listed: R2Objects = await bucket.list({
      prefix: POSTS_PREFIX,
      limit: 1000,
      cursor,
      include: ['customMetadata'],
    });
    for (const object of listed.objects) {
      if (object.customMetadata?.r === '1') total += 1;
    }
    if (!listed.truncated) return total;
    cursor = listed.cursor;
  }
  return null;
}

export async function getPost(bucket: R2Bucket, postId: string): Promise<StoredPost | null> {
  const object = await bucket.get(postKey(postId));
  if (!object) return null;
  return hydrate(await object.json());
}

export async function getPosts(bucket: R2Bucket, ids: readonly string[]): Promise<StoredPost[]> {
  const settled = await Promise.all(ids.map((id) => getPost(bucket, id)));
  return settled.filter((post): post is StoredPost => post !== null);
}

/**
 * Takes the post, not the id, because the author link cannot be derived from an
 * id alone — and looking the post up again just to find its author is a read
 * every caller has already done.
 */
export async function deletePost(bucket: R2Bucket, post: StoredPost): Promise<void> {
  // Links first: a run that dies between the two leaves a link pointing at a
  // post that is gone, which `listAuthorPosts` drops silently. The other order
  // leaves a live post nobody can find in their own list.
  await bucket.delete(authorLinkKey(post.authorId, post.id));
  if (post.sourceId) await bucket.delete(sourcePostKey(post.sourceId, post.id));
  await bucket.delete(postKey(post.id));
}

export interface AuthorPostWindow {
  postIds: string[];
  /** Feed back as `cursor`. `null` when this author has nothing older. */
  nextCursor: string | null;
}

/**
 * One account's posts, newest first.
 *
 * A single `list` per page with no filtering, because the prefix already *is*
 * the filter — unlike the feed's candidate scan, this cannot run out of budget
 * partway and have to admit it only looked at some of them.
 *
 * Hidden posts are included on purpose: this is the only place their author can
 * still see and delete them.
 */
export async function listAuthorPosts(
  bucket: R2Bucket,
  userId: string,
  wanted: number,
  cursor?: string
): Promise<AuthorPostWindow> {
  const listed: R2Objects = await bucket.list({
    prefix: authorPrefix(userId),
    limit: Math.min(1000, Math.max(1, wanted)),
    cursor,
  });

  const postIds: string[] = [];
  for (const object of listed.objects) {
    const parsed = parseAuthorLinkKey(object.key);
    if (parsed) postIds.push(parsed.postId);
  }

  return { postIds, nextCursor: listed.truncated ? listed.cursor : null };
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
  cursor?: string,
  { includeRaw = false }: { includeRaw?: boolean } = {}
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
      const candidate = toCandidate(id, object.customMetadata, includeRaw);
      if (candidate) candidates.push(candidate);
    }

    truncated = listed.truncated;
    nextCursor = listed.truncated ? listed.cursor : null;
  }

  return { candidates, nextCursor };
}
