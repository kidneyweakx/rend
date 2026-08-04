// Posts: the index in D1, the body in R2.
//
// What used to be four hand-built indexes — `posts/` ordered by an inverted
// timestamp, `authors/<userId>/<postId>`, `srcposts/<sourceId>/<postId>`, and
// ranking inputs mirrored into customMetadata — is one table and five indexes.
// A feed page went from 22 R2 Class A operations to zero.
//
// The split, and the rule for deciding what goes where:
//
//   D1    everything a request filters, sorts, counts or joins on
//   R2    the body, written once and never edited
//
// `text` and `original_text` appear in *both*, and that is deliberate: D1 keeps
// a bounded hot window so the feed never touches R2, while R2 stays the
// permanent archive so D1's 10 GB ceiling is never what decides how many posts
// xrend can hold. A row whose window expired has `text IS NULL` and reads the
// body back. See `evictColdBodies` and spec.md §2.2.
//
// Only `text` and `original_text` are ever read back out of R2. Everything else
// comes from the row, so moderation state changing (hide, restore) is one
// `UPDATE` and never rewrites the archived body.

import type { HeatReport, PostCategory, RemoteOrigin } from '@repo/core';
import { isPostCategory } from '@repo/core';
import { newPostId, postKey } from './keys';
import {
  REACTION_AGGREGATE,
  REACTION_JOIN,
  toPostReactions,
  type PostReactions,
  type ReactionColumns,
} from './reactions';
import type { Store } from './store';

/** The domain shape. Assembled from a D1 row, plus R2 when the window expired. */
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
  /** Which 聯邦來源 pulled this in, when one did. */
  sourceId?: string | null;
  /**
   * Imported without being cooled — 暴力模式 content.
   *
   * Only the ingest ever sets this, and only while some account has the mode
   * on. `text` is then the author's real words, `softenedBy` is `'none'`, and
   * `heat` is the genuine (usually hot) reading — nothing here pretends a
   * rewrite happened.
   */
  raw?: boolean;
  /**
   * When enough distinct people reported this post for it to be pulled pending
   * review. Hidden posts stay in the archive — the author can still see and
   * delete their own, and the operator needs to be able to read one to decide
   * whether to restore it. They are simply never ranked or searched.
   */
  hiddenAt?: number | null;
}

export interface PostCandidate {
  id: string;
  category: PostCategory;
  heat: number;
  authorId: string;
  createdAt: number;
}

interface PostRow {
  id: string;
  author_id: string;
  category: string;
  heat: number;
  heat_json: string;
  softened_by: string;
  created_at: number;
  hidden_at: number | null;
  raw: number;
  source_id: string | null;
  remote_json: string | null;
  topics_json: string;
  text: string | null;
  original_text: string | null;
}

const POST_COLUMNS =
  'id, author_id, category, heat, heat_json, softened_by, created_at,' +
  ' hidden_at, raw, source_id, remote_json, topics_json, text, original_text';

/** Ranking only needs these five, so the candidate scan never reads a body. */
const CANDIDATE_COLUMNS = 'id, author_id, category, heat, created_at';

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/**
 * A row plus its body becomes a post.
 *
 * `body` is what R2 had, and is only consulted for the two text fields — every
 * other value comes from the row, which is the one that moderation updates.
 * Null when the window has not expired, in which case the row carries the text.
 */
function toPost(row: PostRow, body?: { text: string; originalText: string | null } | null): StoredPost {
  return {
    id: row.id,
    authorId: row.author_id,
    text: row.text ?? body?.text ?? '',
    originalText: row.original_text ?? body?.originalText ?? null,
    category: isPostCategory(row.category) ? row.category : 'soft_daily',
    heat: parseJson<HeatReport>(row.heat_json, {
      score: row.heat,
      level: 'calm',
      signals: [],
    } as unknown as HeatReport),
    softenedBy: row.softened_by as StoredPost['softenedBy'],
    createdAt: row.created_at,
    topics: parseJson<string[]>(row.topics_json, []),
    remote: parseJson<RemoteOrigin | null>(row.remote_json, null),
    sourceId: row.source_id,
    raw: row.raw === 1,
    hiddenAt: row.hidden_at,
  };
}

function toCandidate(row: Pick<PostRow, 'id' | 'author_id' | 'category' | 'heat' | 'created_at'>):
  | PostCandidate
  | null {
  if (!isPostCategory(row.category)) return null;
  if (!Number.isFinite(row.heat) || !Number.isFinite(row.created_at)) return null;
  return {
    id: row.id,
    category: row.category,
    heat: row.heat,
    authorId: row.author_id,
    createdAt: row.created_at,
  };
}

/**
 * Read the two text fields back out of the archive.
 *
 * Only reached for posts whose hot window expired, which the feed's freshness
 * half-life makes vanishingly rare there — but 「我的貼文」 and a direct link to
 * an old post go through here, so it is not dead code.
 */
async function readBody(
  bucket: R2Bucket,
  postId: string
): Promise<{ text: string; originalText: string | null } | null> {
  const object = await bucket.get(postKey(postId));
  if (!object) return null;
  const parsed = (await object.json()) as Partial<StoredPost>;
  return {
    text: typeof parsed.text === 'string' ? parsed.text : '',
    originalText: typeof parsed.originalText === 'string' ? parsed.originalText : null,
  };
}

/**
 * Write the body, then the index.
 *
 * That order, not the other one: a run that dies between the two leaves an
 * orphaned body in R2 — invisible, harmless, and sweepable. The reverse leaves
 * an index row whose body was never written, which renders as a blank post.
 *
 * The index is what makes a post visible, so it is created last. `deletePost`
 * is the mirror image and destroys it first.
 */
export async function putPost(store: Store, post: StoredPost): Promise<void> {
  await store.bucket.put(postKey(post.id), JSON.stringify(post), {
    httpMetadata: { contentType: 'application/json' },
  });

  await indexArchivedPost(store, post);
}

/**
 * Publish the D1 row for a body that is already safely archived in R2.
 *
 * Normal writes must call {@link putPost}; this lower-level seam exists for the
 * one-time legacy backfill, where rewriting the live archive would discard the
 * custom metadata the pre-cutover Worker still reads.
 */
export async function indexArchivedPost(store: Store, post: StoredPost): Promise<void> {

  const writePost = store.db
    .prepare(
      `INSERT INTO posts (${POST_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         category = excluded.category,
         heat = excluded.heat,
         heat_json = excluded.heat_json,
         softened_by = excluded.softened_by,
         hidden_at = excluded.hidden_at,
         raw = excluded.raw,
         source_id = excluded.source_id,
         remote_json = excluded.remote_json,
         topics_json = excluded.topics_json,
         text = excluded.text,
         original_text = excluded.original_text`
    )
    .bind(
      post.id,
      post.authorId,
      post.category,
      post.heat.score,
      JSON.stringify(post.heat),
      post.softenedBy,
      post.createdAt,
      post.hiddenAt ?? null,
      post.raw ? 1 : 0,
      post.sourceId ?? null,
      post.remote ? JSON.stringify(post.remote) : null,
      JSON.stringify(post.topics ?? []),
      post.text,
      post.originalText
    );

  // The post row and its topic links become visible together. Keeping this in
  // `putPost` means a new write path cannot publish a post while forgetting the
  // directory/index side of it, and replacing a post cannot leave stale links.
  const uniqueTopics = [...new Set(post.topics ?? [])];
  await store.db.batch([
    writePost,
    store.db.prepare('DELETE FROM post_topics WHERE post_id = ?').bind(post.id),
    ...uniqueTopics.map((topic) =>
      store.db
        .prepare('INSERT INTO post_topics (post_id, topic) VALUES (?, ?)')
        .bind(post.id, topic)
    ),
  ]);
}

/**
 * Pull a post out of circulation.
 *
 * One `UPDATE`. The R2 body is content and does not change when moderation
 * state does — which is why `hiddenAt` is read from the row and never from the
 * archive.
 */
export async function hidePost(store: Store, post: StoredPost, now: number): Promise<StoredPost> {
  await store.db.prepare('UPDATE posts SET hidden_at = ? WHERE id = ?').bind(now, post.id).run();
  return { ...post, hiddenAt: now };
}

/** Put a hidden post back into circulation. The inverse of {@link hidePost}. */
export async function restorePost(store: Store, post: StoredPost): Promise<StoredPost> {
  await store.db.prepare('UPDATE posts SET hidden_at = NULL WHERE id = ?').bind(post.id).run();
  return { ...post, hiddenAt: null };
}

/**
 * A row whose window expired and whose body is gone is not a post.
 *
 * That pairing is exactly the state a delete which died between its two calls
 * leaves behind, and the honest answer is that there is nothing there — the
 * alternative is rendering a card with an empty body, which is the blank post
 * the write ordering exists to prevent.
 */
async function resolve(store: Store, row: PostRow): Promise<StoredPost | null> {
  if (row.text !== null) return toPost(row);
  const body = await readBody(store.bucket, row.id);
  return body ? toPost(row, body) : null;
}

export async function getPost(store: Store, postId: string): Promise<StoredPost | null> {
  const row = await store.db
    .prepare(`SELECT ${POST_COLUMNS} FROM posts WHERE id = ?`)
    .bind(postId)
    .first<PostRow>();
  return row ? resolve(store, row) : null;
}

/**
 * Several posts, in the order asked for.
 *
 * One query for the whole page. Only rows whose window expired cost an R2 read,
 * and on the feed path there are none — see the note at the top of the file.
 */
export async function getPosts(store: Store, ids: readonly string[]): Promise<StoredPost[]> {
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => '?').join(', ');
  const { results } = await store.db
    .prepare(`SELECT ${POST_COLUMNS} FROM posts WHERE id IN (${placeholders})`)
    .bind(...ids)
    .all<PostRow>();

  const resolved = new Map(
    (await Promise.all(results.map(async (row) => [row.id, await resolve(store, row)] as const)))
      .filter((entry): entry is [string, StoredPost] => entry[1] !== null)
  );

  // Ranked order, not row order: `recommend()` decided the sequence and an
  // `IN (…)` result set has no obligation to preserve it.
  return ids.flatMap((id) => {
    const post = resolved.get(id);
    return post ? [post] : [];
  });
}

/**
 * A page of posts and their reactions, in one query.
 *
 * This is the second half of a feed request, and the reason the whole move was
 * worth doing: the counts and the viewer's own reaction used to cost one R2
 * `list()` *per post* — twenty of the twenty-two Class A operations a page
 * spent. They are now an aggregate on a join that was already happening.
 *
 * Counted straight off the rows rather than from a denormalised column, so
 * there is no cached total that can drift away from the reactions it claims to
 * describe. See `migrations/0002_reactions_and_blocks.sql`.
 */
export async function getPostsForViewer(
  store: Store,
  ids: readonly string[],
  viewerId: string | null,
  {
    publicView = false,
    includeRaw = false,
  }: { publicView?: boolean; includeRaw?: boolean } = {}
): Promise<{ post: StoredPost; reactions: PostReactions }[]> {
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => '?').join(', ');
  const { results } = await store.db
    .prepare(
      `SELECT ${POST_COLUMNS.split(', ')
        .map((column) => `p.${column}`)
        .join(', ')}, ${REACTION_AGGREGATE}
       FROM posts p
       ${REACTION_JOIN}
       WHERE p.id IN (${placeholders})
         -- Candidate queries filter these first for ranking and efficiency. A
         -- public detail read repeats them here in the same statement that
         -- returns the bodies, closing the window where moderation, a mode
         -- change, or a new block lands between the two reads.
         AND (? = 0 OR p.hidden_at IS NULL)
         AND (? = 0 OR ? = 1 OR p.raw = 0)
         AND (? = 0 OR ? IS NULL OR p.author_id NOT IN (
               SELECT blocked_id FROM blocks WHERE blocker_id = ?
             ))
       GROUP BY p.id`
    )
    // The viewer binds before the ids: `REACTION_AGGREGATE` holds the only `?`
    // ahead of the `IN` list.
    .bind(
      viewerId,
      ...ids,
      publicView ? 1 : 0,
      publicView ? 1 : 0,
      includeRaw ? 1 : 0,
      publicView ? 1 : 0,
      viewerId,
      viewerId
    )
    .all<PostRow & ReactionColumns>();

  const entries = await Promise.all(
    results.map(async (row) => {
      const post = await resolve(store, row);
      return post ? ([row.id, { post, reactions: toPostReactions(row) }] as const) : null;
    })
  );
  const byId = new Map(entries.filter((entry) => entry !== null));

  // Ranked order, not row order.
  return ids.flatMap((id) => {
    const entry = byId.get(id);
    return entry ? [entry] : [];
  });
}

/**
 * Destroy the index first, then the body.
 *
 * A run that dies between the two leaves an orphaned body — invisible, because
 * nothing can reach a post whose row is gone. The mirror image of `putPost`.
 */
export async function deletePost(store: Store, post: StoredPost): Promise<void> {
  await store.db.prepare('DELETE FROM posts WHERE id = ?').bind(post.id).run();
  await store.bucket.delete(postKey(post.id));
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
 * A window of the newest posts, ranking inputs only.
 *
 * `wanted` is a candidate count, not a page size: the ranker needs more
 * candidates than it returns, and night-snack mode discards most of them.
 *
 * `includeRaw` is default-deny. A caller that forgets it shows less than it
 * could rather than showing uncooled posts to somebody who never asked — the
 * filter that must not fail open.
 */
export async function listCandidates(
  store: Store,
  wanted: number,
  cursor?: string,
  { includeRaw = false, viewerId = null }: { includeRaw?: boolean; viewerId?: string | null } = {}
): Promise<CandidateWindow> {
  const { results } = await store.db
    .prepare(
      // Numbered parameters throughout: the cursor and the viewer each appear
      // twice, and mixing `?` with `?N` in SQLite makes the bare ones depend on
      // the numbered ones' values.
      `SELECT ${CANDIDATE_COLUMNS} FROM posts
       WHERE hidden_at IS NULL
         AND (?1 = 1 OR raw = 0)
         AND (?2 IS NULL OR id > ?2)
         -- Applied here rather than as a filter in the app, so a block actually
         -- stops content being served instead of being something a patched
         -- client could skip. A guest binds null and blocks nobody.
         AND (?3 IS NULL OR author_id NOT IN (
               SELECT blocked_id FROM blocks WHERE blocker_id = ?3
             ))
       ORDER BY id
       LIMIT ?4`
    )
    .bind(includeRaw ? 1 : 0, cursor ?? null, viewerId, wanted)
    .all<PostRow>();

  const candidates = results.flatMap((row) => {
    const candidate = toCandidate(row);
    return candidate ? [candidate] : [];
  });

  // A short page means the archive ran out, not that the scan gave up — there
  // is no call budget here to run out of.
  const last = results.at(-1);
  return {
    candidates,
    nextCursor: results.length === wanted && last ? last.id : null,
  };
}

export interface HiddenPostWindow {
  postIds: string[];
  /** Feed back as `cursor`. `null` when the archive is exhausted. */
  nextCursor: string | null;
  /**
   * Whether the scan stopped early with rows still unread.
   *
   * Always false now: this is an index range scan, so a short page means there
   * are no more hidden posts rather than that the budget ran out. Kept in the
   * shape so the review UI keeps its honest-truncation copy for the day some
   * other bound appears — see spec.md §6.4.
   */
  truncated: boolean;
}

/** Posts that reports pulled from circulation, newest first. */
export async function listHiddenPosts(
  store: Store,
  wanted: number,
  cursor?: string
): Promise<HiddenPostWindow> {
  const { results } = await store.db
    .prepare(
      `SELECT id FROM posts
       WHERE hidden_at IS NOT NULL AND (?1 IS NULL OR id > ?1)
       ORDER BY id
       LIMIT ?2`
    )
    .bind(cursor ?? null, wanted)
    .all<{ id: string }>();

  const postIds = results.map((row) => row.id);
  return {
    postIds,
    nextCursor: postIds.length === wanted ? (postIds.at(-1) ?? null) : null,
    truncated: false,
  };
}

/**
 * How many uncooled posts are in the archive.
 *
 * Used to return `null` when the scan hit its bound, because a number that
 * silently meant "at least this many" is the kind of confident-looking figure
 * rule 8 exists to stop. A `COUNT(*)` over a partial index has no bound to hit,
 * so the honest answer is now always a number — the nullable return stays
 * because the screen still has copy for a count it could not get.
 */
export async function countRawPosts(store: Store): Promise<number | null> {
  const row = await store.db
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE raw = 1')
    .first<{ n: number }>();
  return row?.n ?? null;
}

export interface AuthorPostWindow {
  postIds: string[];
  /** Feed back as `cursor`. `null` when this author has nothing older. */
  nextCursor: string | null;
}

/**
 * One account's posts, newest first.
 *
 * Hidden posts are included on purpose: this is the only place their author can
 * still see and delete them.
 */
export async function listAuthorPosts(
  store: Store,
  userId: string,
  wanted: number,
  cursor?: string
): Promise<AuthorPostWindow> {
  const { results } = await store.db
    .prepare(
      `SELECT id FROM posts
       WHERE author_id = ?1 AND (?2 IS NULL OR id > ?2)
       ORDER BY id
       LIMIT ?3`
    )
    .bind(userId, cursor ?? null, wanted)
    .all<{ id: string }>();

  const postIds = results.map((row) => row.id);
  return {
    postIds,
    nextCursor: postIds.length === wanted ? (postIds.at(-1) ?? null) : null,
  };
}

/** Every post one account wrote. For account deletion, which needs them all. */
export async function listAllAuthorPostIds(store: Store, userId: string): Promise<string[]> {
  const { results } = await store.db
    .prepare('SELECT id FROM posts WHERE author_id = ?')
    .bind(userId)
    .all<{ id: string }>();
  return results.map((row) => row.id);
}

/**
 * Everything one account wrote: index rows first, then the bodies.
 *
 * `postIds` comes from the caller rather than being re-queried, because account
 * deletion has to discover them *before* it deletes anything — the reaction,
 * topic and report sweeps are all keyed by post id, and a run that removed the
 * posts first would have no way to find what belonged to them on a retry.
 *
 * The rows go in one statement keyed on `author_id`, so nothing here is bounded
 * by how many parameters a query can take.
 */
export async function deleteAuthorPosts(
  store: Store,
  userId: string,
  postIds: readonly string[]
): Promise<void> {
  await store.db.prepare('DELETE FROM posts WHERE author_id = ?').bind(userId).run();
  // R2 takes at most 1000 keys per call.
  for (let i = 0; i < postIds.length; i += 1000) {
    await store.bucket.delete(postIds.slice(i, i + 1000).map(postKey));
  }
}

/** One 聯邦來源's imports, newest first. Was `srcposts/<sourceId>/<postId>`. */
export async function listSourcePostIds(
  store: Store,
  sourceId: string,
  wanted: number,
  cursor?: string
): Promise<AuthorPostWindow> {
  const { results } = await store.db
    .prepare(
      `SELECT id FROM posts
       WHERE source_id = ?1 AND (?2 IS NULL OR id > ?2)
       ORDER BY id
       LIMIT ?3`
    )
    .bind(sourceId, cursor ?? null, wanted)
    .all<{ id: string }>();

  const postIds = results.map((row) => row.id);
  return {
    postIds,
    nextCursor: postIds.length === wanted ? (postIds.at(-1) ?? null) : null,
  };
}

export interface PostSearchWindow {
  postIds: string[];
  /** Oldest body still present in D1's bounded text window. */
  coveredSince: number | null;
}

/** `%`, `_`, and the escape marker itself are ordinary search text. */
function likePattern(query: string): string {
  return `%${query.replace(/[!%_]/g, (character) => `!${character}`)}%`;
}

/**
 * Search the complete D1 hot window, including cooled and original text.
 *
 * The body cache is the honest boundary: rows outside it remain in the R2
 * archive but are not searchable. Returning the oldest covered timestamp lets
 * the client say exactly that without pretending this is a full-text index.
 */
export async function searchPostIds(
  store: Store,
  query: string,
  wanted: number,
  { includeRaw = false, viewerId = null }: { includeRaw?: boolean; viewerId?: string | null } = {}
): Promise<PostSearchWindow> {
  const pattern = likePattern(query.trim());
  const [matches, coverage] = await Promise.all([
    store.db
      .prepare(
        `SELECT p.id
         FROM posts p
         WHERE p.text IS NOT NULL
           AND p.hidden_at IS NULL
           AND (?1 = 1 OR p.raw = 0)
           AND (?2 IS NULL OR p.author_id NOT IN (
                 SELECT blocked_id FROM blocks WHERE blocker_id = ?2
               ))
           AND (
             p.text LIKE ?3 ESCAPE '!' COLLATE NOCASE
             OR COALESCE(p.original_text, '') LIKE ?3 ESCAPE '!' COLLATE NOCASE
             OR EXISTS (
                  SELECT 1 FROM post_topics pt
                  WHERE pt.post_id = p.id
                    AND pt.topic LIKE ?3 ESCAPE '!' COLLATE NOCASE
                )
           )
         ORDER BY p.id
         LIMIT ?4`
      )
      .bind(includeRaw ? 1 : 0, viewerId, pattern, wanted)
      .all<{ id: string }>(),
    store.db
      .prepare('SELECT MIN(created_at) AS covered_since FROM posts WHERE text IS NOT NULL')
      .first<{ covered_since: number | null }>(),
  ]);

  return {
    postIds: matches.results.map((row) => row.id),
    coveredSince: coverage?.covered_since ?? null,
  };
}

/**
 * Drop the cached bodies of posts outside the hot window.
 *
 * Two independent gates, whichever bites first. The age one handles ordinary
 * growth; the row-count one is the brake that matters, because the federated
 * ingest's volume is decided by other people's servers and a time window alone
 * would let one busy hashtag fill a capped database.
 *
 * Never deletes rows. The row *is* the index — evicting it would unpublish the
 * post rather than archive it.
 */
export async function evictColdBodies(
  store: Store,
  now: number,
  { windowDays = TEXT_WINDOW_DAYS, windowRows = TEXT_WINDOW_ROWS } = {}
): Promise<number> {
  const cutoff = now - windowDays * 24 * 60 * 60 * 1000;

  const byAge = await store.db
    .prepare('UPDATE posts SET text = NULL, original_text = NULL WHERE text IS NOT NULL AND created_at < ?')
    .bind(cutoff)
    .run();

  // Anything still holding a body beyond the row cap, oldest first.
  const byCount = await store.db
    .prepare(
      `UPDATE posts SET text = NULL, original_text = NULL
       WHERE id IN (
         SELECT id FROM posts WHERE text IS NOT NULL
         ORDER BY created_at DESC
         LIMIT -1 OFFSET ?
       )`
    )
    .bind(windowRows)
    .run();

  return (byAge.meta.changes ?? 0) + (byCount.meta.changes ?? 0);
}

/** 180 days. Long enough that search covers what people actually look for. */
export const TEXT_WINDOW_DAYS = 180;

/**
 * The brake on an uncapped source. At ~600 bytes a body this is under 250 MB,
 * against D1's 10 GB ceiling — deliberately far below it, because the point is
 * to never find out what happens at the ceiling.
 */
export const TEXT_WINDOW_ROWS = 400_000;
