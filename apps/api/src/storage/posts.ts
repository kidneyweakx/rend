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

import type {
  CandidateCursorInput,
  CandidateLane,
  CandidateNeed,
  FeedMode,
  HeatReport,
  PostCategory,
  PostImage,
  RemoteOrigin,
} from '@repo/core';
import {
  CANDIDATE_INVALIDATIONS_MAX,
  CANDIDATE_LANES,
  CANDIDATE_NEED_PER_LANE_MAX,
  POST_CATEGORIES,
  allowedCategoriesAt,
  isPostCategory,
} from '@repo/core';
import { newPostId, postIdRange, postKey } from './keys';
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
  /**
   * Pictures on the origin instance's media host, referenced not copied.
   *
   * Only ever set by the fediverse ingest; there is no upload path, so a post
   * written here has none. Unlike `text`, these are never evicted — they are a
   * reference rather than content, and a row that lost them could not draw a
   * card without reading R2.
   */
  images?: PostImage[];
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
  images_json: string | null;
  text: string | null;
  original_text: string | null;
}

const POST_COLUMNS =
  'id, author_id, category, heat, heat_json, softened_by, created_at,' +
  ' hidden_at, raw, source_id, remote_json, topics_json, images_json,' +
  ' text, original_text';

/** Candidate scans only need these five, so they never read a body. */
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
function toPost(
  row: PostRow,
  body?: { text: string; originalText: string | null } | null
): StoredPost {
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
    // `[]` for every row written before the column existed. A post from before
    // the ingest read attachments genuinely has none on record, and inventing a
    // placeholder for one would be claiming we know it had a picture.
    images: parseJson<PostImage[]>(row.images_json, []),
    remote: parseJson<RemoteOrigin | null>(row.remote_json, null),
    sourceId: row.source_id,
    raw: row.raw === 1,
    hiddenAt: row.hidden_at,
  };
}

function toCandidate(
  row: Pick<PostRow, 'id' | 'author_id' | 'category' | 'heat' | 'created_at'>
): PostCandidate | null {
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
      `INSERT INTO posts (${POST_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         category = excluded.category,
         heat = excluded.heat,
         heat_json = excluded.heat_json,
         softened_by = excluded.softened_by,
         hidden_at = excluded.hidden_at,
         raw = excluded.raw,
         -- Keep the first acquisition path as the scalar compatibility value.
         -- post_sources below is authoritative and keeps every later path.
         source_id = COALESCE(posts.source_id, excluded.source_id),
         remote_json = excluded.remote_json,
         topics_json = excluded.topics_json,
         images_json = excluded.images_json,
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
      // NULL rather than `'[]'` when there are none, which is most posts: every
      // local one, and every remote one whose author attached nothing.
      post.images?.length ? JSON.stringify(post.images) : null,
      post.text,
      post.originalText
    );

  // The post row and its topic links become visible together. Keeping this in
  // `putPost` means a new write path cannot publish a post while forgetting the
  // directory/index side of it, and replacing a post cannot leave stale links.
  const uniqueTopics = [...new Set(post.topics ?? [])];
  await store.db.batch([
    writePost,
    store.db
      .prepare(
        `INSERT INTO post_sources (post_id, source_id)
         SELECT ?1, ?2 WHERE ?2 IS NOT NULL
         ON CONFLICT (post_id, source_id) DO NOTHING`
      )
      .bind(post.id, post.sourceId ?? null),
    store.db.prepare('DELETE FROM post_topics WHERE post_id = ?').bind(post.id),
    ...uniqueTopics.map((topic) =>
      store.db
        .prepare('INSERT INTO post_topics (post_id, topic) VALUES (?, ?)')
        .bind(post.id, topic)
    ),
  ]);
}

/**
 * Record another truthful acquisition path for an already-indexed post.
 *
 * The `EXISTS` is intentional. An R2 dedupe marker can outlive a deleted D1
 * post after a partial cleanup; replaying that marker must be a harmless no-op,
 * not a foreign-key failure. The primary key makes repeated acquisition through
 * the same source idempotent.
 */
export async function associatePostSource(
  store: Store,
  postId: string,
  sourceId: string
): Promise<void> {
  await store.db
    .prepare(
      `INSERT INTO post_sources (post_id, source_id)
       SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?1)
       ON CONFLICT (post_id, source_id) DO NOTHING`
    )
    .bind(postId, sourceId)
    .run();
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
    (
      await Promise.all(results.map(async (row) => [row.id, await resolve(store, row)] as const))
    ).filter((entry): entry is [string, StoredPost] => entry[1] !== null)
  );

  // Caller's order, not row order: the caller decided the sequence and an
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
    hotOnly = false,
  }: { publicView?: boolean; includeRaw?: boolean; hotOnly?: boolean } = {}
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
         -- Candidate queries filter these first for efficiency. A
         -- public detail read repeats them here in the same statement that
         -- returns the bodies, closing the window where moderation, a mode
         -- change, or a new block lands between the two reads.
         AND (? = 0 OR p.hidden_at IS NULL)
         AND (? = 0 OR ? = 1 OR p.raw = 0)
         AND (? = 0 OR ? IS NULL OR p.author_id NOT IN (
               SELECT blocked_id FROM blocks WHERE blocker_id = ?
             ))
         ${hotOnly ? 'AND p.text IS NOT NULL' : ''}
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

  // Caller's order, not row order.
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
 *
 * The row and its tombstone go in one batch, i.e. one transaction. Deleting
 * without recording it would leave the post sitting in every device's candidate
 * reservoir until the local TTL expired — see {@link listCandidateLanes} and
 * `migrations/0006_candidate_supply.sql`.
 *
 * `now` defaults rather than being required because every existing caller is a
 * route that has no clock of its own; pass one where the caller does.
 */
export async function deletePost(store: Store, post: StoredPost, now = Date.now()): Promise<void> {
  await store.db.batch([
    store.db.prepare('DELETE FROM posts WHERE id = ?').bind(post.id),
    store.db.prepare(TOMBSTONE_SQL).bind(post.id, now),
  ]);
  await store.bucket.delete(postKey(post.id));
}

/**
 * Idempotent: a delete retried after a partial failure records the same row
 * again with a fresher timestamp, which is the honest reading — the second
 * attempt is when the deletion became true for everyone.
 */
const TOMBSTONE_SQL = `INSERT INTO post_deletions (post_id, deleted_at) VALUES (?, ?)
   ON CONFLICT(post_id) DO UPDATE SET deleted_at = excluded.deleted_at`;

/**
 * Rewrite an imported post's content after its author edited it upstream.
 *
 * Only for federated posts, and only the fields the author's words decide:
 * text, original, heat, cooler engine, raw, topics, pictures and the remote
 * origin. Identity (`id`, `author_id`, `created_at`), provenance and moderation
 * state are the row's and are not touched — in particular `hidden_at`, which a
 * report may have set between our read and this write, stays whatever it is.
 *
 * Body first, then index, as {@link putPost}: a run that dies between the two
 * leaves the archive ahead of the row, which the next reconciliation notices
 * (it compares against the row) and finishes.
 *
 * A row whose body window already expired stays expired: `text` is only
 * written where the row still caches one, so an edit cannot quietly pull an old
 * post back into the hot window the eviction sweep measured.
 *
 * The update is also recorded as an invalidation, in the tombstone table the
 * candidate supply already reads. A device holding the old wording in its
 * reservoir drops it on its next sync instead of showing, for up to a week,
 * words the author has since taken back. That costs the post on those devices;
 * showing a retracted sentence is the worse of the two (rule 8).
 */
export async function replaceRemoteContent(
  store: Store,
  post: StoredPost,
  now = Date.now()
): Promise<void> {
  await store.bucket.put(postKey(post.id), JSON.stringify(post), {
    httpMetadata: { contentType: 'application/json' },
  });

  const uniqueTopics = [...new Set(post.topics ?? [])];
  await store.db.batch([
    store.db
      .prepare(
        `UPDATE posts SET
           heat = ?2, heat_json = ?3, softened_by = ?4, raw = ?5,
           remote_json = ?6, topics_json = ?7, images_json = ?8,
           text = CASE WHEN text IS NULL THEN NULL ELSE ?9 END,
           original_text = CASE WHEN text IS NULL THEN NULL ELSE ?10 END
         WHERE id = ?1 AND remote_json IS NOT NULL`
      )
      .bind(
        post.id,
        post.heat.score,
        JSON.stringify(post.heat),
        post.softenedBy,
        post.raw ? 1 : 0,
        post.remote ? JSON.stringify(post.remote) : null,
        JSON.stringify(post.topics ?? []),
        post.images?.length ? JSON.stringify(post.images) : null,
        post.text,
        post.originalText
      ),
    store.db.prepare('DELETE FROM post_topics WHERE post_id = ?').bind(post.id),
    ...uniqueTopics.map((topic) =>
      store.db
        .prepare(
          `INSERT INTO post_topics (post_id, topic)
           SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?1)`
        )
        .bind(post.id, topic)
    ),
    store.db.prepare(TOMBSTONE_SQL).bind(post.id, now),
  ]);
}

/**
 * Forget that one source carried this post, without deleting the post.
 *
 * For a tag source that no longer lists it: the author may simply have edited
 * the tag away, and the post is still somebody else's real, public writing that
 * other sources carry.
 */
export async function dissociatePostSource(
  store: Store,
  postId: string,
  sourceId: string
): Promise<void> {
  await store.db
    .prepare('DELETE FROM post_sources WHERE post_id = ? AND source_id = ?')
    .bind(postId, sourceId)
    .run();
}

export interface SourceWindowPost {
  post: StoredPost;
  /**
   * How many *other* sources that are still polled — registered, or one of the
   * operator's (`operatorSourceIds`, which live in env rather than the table) —
   * also carry this post. Zero means this source is the only thing that will
   * ever look at it again.
   */
  otherPolledSources: number;
}

/**
 * Upper bound on posts reconciled per source read. A read covers at most a few
 * dozen upstream entries, so the window cannot honestly hold more imports than
 * this; the bound is here so a pathological window can never turn one cron
 * round into an unbounded scan.
 */
export const RECONCILE_MAX = 200;

/**
 * Posts this source brought in whose timestamp falls inside `[oldest, newest]`.
 *
 * One statement, and a range scan: the time window becomes an id range on
 * `post_sources_source (source_id, post_id)`, because post ids are inverted
 * timestamps. `created_at` is re-checked on the row so the result is exactly
 * the window, never a post just outside it.
 *
 * Bodies come back through {@link resolve}, so a post whose window expired costs
 * one R2 read here. This runs in the cron, not on the feed path, and a fresh
 * read's window is the newest few dozen posts — evicted ones are rare in it.
 */
export async function listSourcePostsInWindow(
  store: Store,
  sourceId: string,
  window: { oldest: number; newest: number },
  operatorSourceIds: readonly string[]
): Promise<SourceWindowPost[]> {
  const { from, to } = postIdRange(window.oldest, window.newest);
  const { results } = await store.db
    .prepare(
      `SELECT ${POST_COLUMNS.split(', ')
        .map((column) => `p.${column}`)
        .join(', ')},
         (SELECT COUNT(*) FROM post_sources other
          WHERE other.post_id = p.id AND other.source_id != ?1
            AND (other.source_id IN (SELECT id FROM sources)
                 OR other.source_id IN (SELECT value FROM json_each(?6)))
         ) AS other_polled
       FROM post_sources ps
       JOIN posts p ON p.id = ps.post_id
       WHERE ps.source_id = ?1
         AND ps.post_id >= ?2 AND ps.post_id < ?3
         AND p.created_at >= ?4 AND p.created_at <= ?5
         AND p.remote_json IS NOT NULL
       ORDER BY ps.post_id
       LIMIT ?7`
    )
    .bind(
      sourceId,
      from,
      to,
      window.oldest,
      window.newest,
      JSON.stringify(operatorSourceIds),
      RECONCILE_MAX
    )
    .all<PostRow & { other_polled: number }>();

  const resolved = await Promise.all(
    results.map(async (row) => {
      const post = await resolve(store, row);
      return post ? { post, otherPolledSources: row.other_polled } : null;
    })
  );
  return resolved.filter((entry): entry is SourceWindowPost => entry !== null);
}

/** Every imported post by one remote author: what an actor `Delete` removes. */
export async function listRemoteAuthorPosts(
  store: Store,
  authorId: string
): Promise<{ id: string; objectId: string; url: string | null }[]> {
  const { results } = await store.db
    .prepare('SELECT id, remote_json FROM posts WHERE author_id = ? AND remote_json IS NOT NULL')
    .bind(authorId)
    .all<{ id: string; remote_json: string }>();
  return results.flatMap((row) => {
    const remote = parseJson<RemoteOrigin | null>(row.remote_json, null);
    return remote ? [{ id: row.id, objectId: remote.objectId, url: remote.url ?? null }] : [];
  });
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
 * A window of the newest visible posts, index columns only.
 *
 * No route reads through this any more — the server-ranked `GET /v1/feed` it
 * fed is gone (cups spec §20), and device supply goes through
 * {@link listCandidateLanes}. It stays as the plainest statement of the
 * visibility rules (hidden, raw, blocks) that the storage tests pin down.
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

/** One page of an actor outbox. */
export interface OutboxWindow {
  posts: StoredPost[];
  /** Feed back as `cursor` for the next page; `null` when there is none. */
  nextCursor: string | null;
  /** Everything the outbox can list, across all pages. */
  total: number;
}

/**
 * An account's federated outbox: what other servers may page through.
 *
 * Exactly the posts xrend would federate today — the account's own, not hidden
 * pending review, not uncooled, not imported — and only while their body is
 * still in D1's hot window. That last condition is what keeps this route at
 * zero R2 reads; it also means `total` counts only what the pages can actually
 * return, so the collection never advertises items nobody can reach (rule 8).
 * Older posts were federated when they were written and live on in followers'
 * servers; the archive is not re-served from here.
 */
export async function listOutboxPosts(
  store: Store,
  userId: string,
  wanted: number,
  cursor?: string
): Promise<OutboxWindow> {
  const where = `author_id = ?1 AND hidden_at IS NULL AND raw = 0
         AND remote_json IS NULL AND text IS NOT NULL`;
  const [page, count] = await Promise.all([
    store.db
      .prepare(
        `SELECT ${POST_COLUMNS} FROM posts
         WHERE ${where} AND (?2 IS NULL OR id > ?2)
         ORDER BY id
         LIMIT ?3`
      )
      .bind(userId, cursor ?? null, wanted)
      .all<PostRow>(),
    store.db
      .prepare(`SELECT COUNT(*) AS n FROM posts WHERE ${where}`)
      .bind(userId)
      .first<{ n: number }>(),
  ]);
  // `text IS NOT NULL` is in the WHERE, so every row carries its body and
  // `toPost` never needs the archive.
  const posts = page.results.map((row) => toPost(row));
  return {
    posts,
    nextCursor: posts.length === wanted ? (posts.at(-1)?.id ?? null) : null,
    total: count?.n ?? 0,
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
 *
 * Tombstones are written from the rows themselves, before they go, for the same
 * reason {@link deletePost} writes one: a deleted account whose posts are still
 * being ranked on somebody's phone is the lie account deletion exists to avoid.
 */
export async function deleteAuthorPosts(
  store: Store,
  userId: string,
  postIds: readonly string[],
  now = Date.now()
): Promise<void> {
  await store.db.batch([
    store.db
      .prepare(
        `INSERT INTO post_deletions (post_id, deleted_at)
         SELECT id, ?2 FROM posts WHERE author_id = ?1
         ON CONFLICT(post_id) DO UPDATE SET deleted_at = excluded.deleted_at`
      )
      .bind(userId, now),
    store.db.prepare('DELETE FROM posts WHERE author_id = ?').bind(userId),
  ]);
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
      `SELECT post_id AS id FROM post_sources
       WHERE source_id = ?1 AND (?2 IS NULL OR post_id > ?2)
       ORDER BY post_id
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
 *
 * Two other things ride along, because both are retention and this is the only
 * scheduled sweep there is:
 *
 *   - the edge of the window is *measured* and written to `storage_meta`, so
 *     `coveredSince` is the number that actually happened rather than
 *     `TEXT_WINDOW_DAYS`. Under federated-ingest pressure the row gate bites
 *     first and the real window is much shorter than 180 days;
 *   - deletion tombstones past their retention are dropped.
 */
export async function evictColdBodies(
  store: Store,
  now: number,
  { windowDays = TEXT_WINDOW_DAYS, windowRows = TEXT_WINDOW_ROWS } = {}
): Promise<number> {
  const cutoff = now - windowDays * 24 * 60 * 60 * 1000;

  const byAge = await store.db
    .prepare(
      'UPDATE posts SET text = NULL, original_text = NULL WHERE text IS NOT NULL AND created_at < ?'
    )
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

  // Measured after both gates ran, because which one bit is not knowable in
  // advance. `posts_evictable` makes this a single seek, not a scan.
  const oldest = await store.db
    .prepare('SELECT MIN(created_at) AS since FROM posts WHERE text IS NOT NULL')
    .first<{ since: number | null }>();

  await store.db.batch([
    store.db
      .prepare(
        `INSERT INTO storage_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .bind(HOT_WINDOW_SINCE_KEY, oldest?.since ?? null, now),
    store.db
      .prepare('DELETE FROM post_deletions WHERE deleted_at < ?')
      .bind(now - INVALIDATION_RETENTION_DAYS * 24 * 60 * 60 * 1000),
  ]);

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

/** Where {@link evictColdBodies} records the window it actually applied. */
const HOT_WINDOW_SINCE_KEY = 'hot_window_since';

/**
 * How long a hide, block or delete stays answerable.
 *
 * One day longer than the client's 7-day reservoir TTL, so a tombstone always
 * outlives the copy it invalidates. A policy cursor older than this cannot be
 * served honestly, and the answer is `resetReservoir`, not a partial list.
 */
export const INVALIDATION_RETENTION_DAYS = 8;

/** Bump when the meaning or retained sources of policy invalidations change. */
export const CANDIDATE_POLICY_VERSION = 'v1';

/** Candidate filters may inspect at most this multiple of the requested page. */
export const CANDIDATE_SCAN_MULTIPLIER = 8;

/** Absolute ceiling on hot posts inspected for one lane in one sync. */
export const CANDIDATE_SCAN_MAX = 320;

/**
 * The oldest post body D1 still holds — i.e. how far back candidates go.
 *
 * Falls back to measuring it when the eviction cron has not run since deploy,
 * rather than returning null or a plausible-looking 180 days. Both branches are
 * measurements; the stored one exists so the candidate query pays a primary-key
 * seek instead of an index MIN.
 */
export async function hotWindowSince(store: Store): Promise<number | null> {
  const row = await store.db
    .prepare(`SELECT ${coveredSinceSql('?1')} AS since`)
    .bind(HOT_WINDOW_SINCE_KEY)
    .first<{ since: number | null }>();
  return row?.since ?? null;
}

/**
 * COALESCE short-circuits in SQLite, so the MIN only runs before the first
 * eviction cron — after which the stored value is the one the sweep measured.
 */
function coveredSinceSql(keyParam: string): string {
  return `COALESCE(
     (SELECT value FROM storage_meta WHERE key = ${keyParam}),
     (SELECT MIN(created_at) FROM posts WHERE text IS NOT NULL)
   )`;
}

// ---------------------------------------------------------------------------
// Candidate supply — the client-owned feed's half of storage.
//
// The server no longer ranks. It answers one question: which posts is this
// viewer allowed to see, along which supply path, newest first. Ordering,
// weighting and every personal signal happen on the device, and none of them
// are expressible in what this function takes.
//
// Three properties this file is responsible for, all of them from §5.4:
//
//   1. Zero R2 reads, structurally. Every lane carries `text IS NOT NULL`, so a
//      candidate cannot be a row whose body was evicted, so the body fetch that
//      follows can never reach `readBody()`. It is the predicate that
//      guarantees it, not the fact that page one is usually fresh — see
//      `migrations/0006_candidate_supply.sql`.
//   2. Bounded inspection. Non-index filters (source membership, block and
//      night category) run only after an 8×, at-most-320-row hot-index scan.
//      Sparse lanes return a short unexhausted page with a progressing cursor;
//      they never walk an unbounded prefix trying to fill `need`.
//   3. One statement. Candidates and invalidations come back together, because
//      an invalidation that arrives in a second round trip arrives after the
//      client has already ranked the post it invalidates.

export interface LaneCandidate extends PostCandidate {
  /** Every matching acquisition path. Empty only for Explore. */
  sourceIds: string[];
}

export interface LaneWindow {
  candidates: LaneCandidate[];
  /** Feed back to continue this lane. Null when there is nothing behind it. */
  nextCursor: string | null;
  /**
   * There is no more supply on this path — including because the lane paged
   * into the hot-window edge. A cursor handed out past that edge would make the
   * client spin on empty pages, so exhaustion is reported instead.
   */
  exhausted: boolean;
  /**
   * Oldest post this lane can ever return. Measured, shared by all three lanes
   * because the window is a property of the archive rather than of a lane.
   */
  coveredSince: number | null;
}

export interface CandidateInvalidations {
  /** Hidden or deleted since the policy cursor. */
  postIds: string[];
  /** Authors this viewer blocked since the policy cursor. */
  authorIds: string[];
  /**
   * The cursor could not be served completely — too old, unreadable, or more
   * events than one sync carries. The client drops everything it holds rather
   * than trusting a list we know is partial.
   */
  resetReservoir: boolean;
}

export interface CandidateSupply {
  lanes: Record<CandidateLane, LaneWindow>;
  invalidations: CandidateInvalidations;
  /** Hand back next sync to receive the invalidations after this moment. */
  policyCursor: string;
  coveredSince: number | null;
}

export interface CandidateRequest {
  viewerId: string | null;
  now: number;
  /** The server's answer, not the phone's. Guests included. */
  mode: FeedMode;
  need: CandidateNeed;
  cursors?: Partial<CandidateCursorInput>;
  /** Default-deny, as everywhere: a caller that forgets it shows less. */
  includeRaw?: boolean;
  /** Operator preset channels, which guests get too. From env, so a parameter. */
  presetSourceIds?: readonly string[];
  /** Bandwidth only — the cursors are what actually stop repeats. */
  exclude?: readonly string[];
}

interface SupplyRow {
  lane: string;
  id: string | null;
  author_id: string | null;
  category: string | null;
  heat: number | null;
  created_at: number | null;
  source_id: string | null;
}

/**
 * A source id encodes its own kind — `sourceId()` in @repo/core builds
 * `tag:<host>:<tag>` and `actor:<host>:<user>`, and `parseSourceId` refuses
 * anything else. Reading the prefix beats a denormalised `kind` column that
 * every write path would have to remember to keep true.
 */
const ACTOR_PREFIX = `substr(ss.source_id, 1, 6) = 'actor:'`;
const TAG_PREFIX = `substr(ss.source_id, 1, 4) = 'tag:'`;

/** The five candidate columns an invalidation row has no answer for. */
const PADDING =
  'NULL AS author_id, NULL AS category, NULL AS heat, NULL AS created_at, NULL AS source_id';

function clampNeed(value: number | undefined): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(CANDIDATE_NEED_PER_LANE_MAX, Math.floor(value as number)));
}

/** A cursor we cannot serve is not the same as no cursor: it means resync. */
function policyPosition(
  raw: string | null | undefined,
  now: number
): { since: number | null; reset: boolean } {
  if (raw === null || raw === undefined) return { since: null, reset: false };
  const match = /^([^:]+):(\d+)$/.exec(raw);
  if (!match || match[1] !== CANDIDATE_POLICY_VERSION) {
    return { since: null, reset: true };
  }
  const since = Number(match[2]);
  if (!Number.isSafeInteger(since) || since < 0 || since > now) {
    return { since: null, reset: true };
  }
  const retentionMs = INVALIDATION_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  if (now - since > retentionMs) return { since: null, reset: true };
  return { since, reset: false };
}

function toLaneCandidate(row: SupplyRow): PostCandidate | null {
  if (row.id === null || row.author_id === null || row.category === null) return null;
  const candidate = toCandidate({
    id: row.id,
    author_id: row.author_id,
    category: row.category,
    heat: row.heat ?? Number.NaN,
    created_at: row.created_at ?? Number.NaN,
  });
  return candidate;
}

/**
 * Candidates for one sync, plus what to throw away, in one statement.
 *
 * Every filter that decides visibility — hidden, raw, block, night mode — is in
 * the SQL rather than in the caller. A block that a patched client could skip is
 * not a block, and a night-mode rule the device evaluates is a rule the device's
 * clock gets to vote on.
 */
export async function listCandidateLanes(
  store: Store,
  request: CandidateRequest
): Promise<CandidateSupply> {
  const { viewerId, now, mode } = request;
  const cursors: Partial<CandidateCursorInput> = request.cursors ?? {};
  const presets = [...new Set(request.presetSourceIds ?? [])];

  const params: unknown[] = [];
  const bind = (value: unknown): string => {
    params.push(value);
    return `?${params.length}`;
  };

  // Bound on first use, because every `?N` has to have a value and a value has
  // to have a `?N` — an unreferenced parameter is a bind-count mismatch, and
  // the whole point of the conditions below is that some of them are absent.
  const once = (make: () => string): (() => string) => {
    let token: string | null = null;
    return () => (token ??= make());
  };

  const viewer = once(() => bind(viewerId));

  const allowed = allowedCategoriesAt(mode === 'night_snack');
  // @repo/core decides which categories a mode allows; this only notices when
  // the answer is "all of them", which is a condition worth not emitting.
  const nightMode = allowed.length < POST_CATEGORIES.length;
  const categories = once(() => allowed.map((category) => bind(category)).join(', '));

  // A lane with no possible supply is exhausted rather than empty: a guest has
  // no subscriptions and never will until they sign in, and handing back a
  // cursor for it would be inviting the client to keep asking.
  const possible: Record<CandidateLane, boolean> = {
    following: viewerId !== null,
    channels: viewerId !== null || presets.length > 0,
    explore: true,
  };

  const sourceSetFor = (lane: Exclude<CandidateLane, 'explore'>): string => {
    if (lane === 'following') {
      return `SELECT ss.source_id FROM source_subscriptions ss
              WHERE ss.user_id = ${viewer()} AND ${ACTOR_PREFIX}`;
    }
    const presetSources = presets.length
      ? `UNION ALL SELECT value AS source_id
           FROM json_each(${bind(JSON.stringify(presets))})`
      : '';
    return `SELECT ss.source_id FROM source_subscriptions ss
            WHERE ss.user_id = ${viewer()} AND ${TAG_PREFIX}
            ${presetSources}`;
  };

  const need: Record<CandidateLane, number> = {
    following: clampNeed(request.need.following),
    channels: clampNeed(request.need.channels),
    explore: clampNeed(request.need.explore),
  };

  const scanned = CANDIDATE_LANES.filter((lane) => possible[lane] && need[lane] > 0);
  const scanBudgets: Record<CandidateLane, number> = {
    following: 0,
    channels: 0,
    explore: 0,
  };

  const ctes: string[] = [];
  const candidateBranches: string[] = [];
  const metadataBranches: string[] = [];
  const invalidationBranches: string[] = [];
  const branches: string[] = [];
  // A guest blocks nobody, so there is no list to materialise and no correlated
  // subquery to run per row.
  if (viewerId !== null && scanned.length > 0) {
    ctes.push(`blocked AS (SELECT blocked_id FROM blocks WHERE blocker_id = ${viewer()})`);
  }

  for (const lane of scanned) {
    if (lane !== 'explore') {
      ctes.push(`lane_${lane}_sources AS (${sourceSetFor(lane)})`);
    }
    // Every base condition here is written *out* of the SQL when it would not
    // constrain anything, rather than being bound as `(? = 1 OR …)`. That is
    // not tidiness: a disjunction leaves `raw` and `id` unconstrained in
    // `posts_feed_hot (hidden_at, raw, id)`, which costs the range scan its
    // ordering and makes SQLite sort — and a sort reads *every* matching row
    // before the LIMIT can throw them away. `EXPLAIN QUERY PLAN` on the
    // built statement should never say `USE TEMP B-TREE FOR ORDER BY`.
    const baseConditions = [
      // The hot window as a predicate. This is the whole R2=0 guarantee: a row
      // without a body is not a candidate, so the body fetch that follows this
      // query has nothing left to go to the archive for.
      'p.text IS NOT NULL',
      'p.hidden_at IS NULL',
    ];
    if (!request.includeRaw) baseConditions.push('p.raw = 0');
    if (lane !== 'explore') {
      // This is constant for the statement, not a membership filter. It lets a
      // signed-in account with no actor/tag sources prove the lane empty without
      // inspecting any posts; per-post membership still happens after LIMIT.
      baseConditions.push(`EXISTS (SELECT 1 FROM lane_${lane}_sources)`);
    }
    // id is an inverted timestamp, so `id >` is "older than", and the index can
    // start the scan there instead of counting past the previous pages.
    const at = cursors[lane];
    if (at) baseConditions.push(`p.id > ${bind(at)}`);

    // Source membership, viewer blocks and night category are not satisfiable
    // by the hot-feed index. Applying any of them before LIMIT lets SQLite walk
    // an unbounded prefix in search of `need` matches. Instead we materialise a
    // bounded newest-first hot range, then filter only that range.
    const postFiltered = lane !== 'explore' || viewerId !== null || nightMode;
    const scanBudget = postFiltered
      ? Math.min(CANDIDATE_SCAN_MAX, need[lane] * CANDIDATE_SCAN_MULTIPLIER)
      : need[lane];
    scanBudgets[lane] = scanBudget;
    const hotIndex = request.includeRaw ? 'posts_feed_hot_all' : 'posts_feed_hot';
    ctes.push(
      `lane_${lane}_scan AS MATERIALIZED (
         SELECT p.id, p.author_id, p.category, p.heat, p.created_at
         FROM posts p INDEXED BY ${hotIndex}
         WHERE ${baseConditions.join('\n           AND ')}
         ORDER BY p.id
         LIMIT ${bind(scanBudget)}
       )`
    );

    const eligibleConditions: string[] = [];
    // 宵夜模式 remains server-enforced, but only after the bounded index scan.
    if (nightMode) eligibleConditions.push(`p.category IN (${categories()})`);
    if (viewerId !== null) {
      // Applied in the query, not in the app: a block that a patched client
      // could skip is not a block.
      eligibleConditions.push('p.author_id NOT IN (SELECT blocked_id FROM blocked)');
    }
    if (lane !== 'explore') {
      eligibleConditions.push(
        `EXISTS (
           SELECT 1 FROM post_sources ps
           JOIN lane_${lane}_sources ls ON ls.source_id = ps.source_id
           WHERE ps.post_id = p.id
         )`
      );
    }

    ctes.push(
      `lane_${lane}_ids AS (
         SELECT p.id, p.author_id, p.category, p.heat, p.created_at
         FROM lane_${lane}_scan p
         ${eligibleConditions.length > 0 ? `WHERE ${eligibleConditions.join('\n           AND ')}` : ''}
         ORDER BY p.id
         LIMIT ${bind(need[lane])}
       )`
    );
    metadataBranches.push(
      `SELECT 'meta:${lane}' AS lane, MAX(id) AS id, NULL AS author_id,
              NULL AS category, NULL AS heat, COUNT(*) AS created_at,
              NULL AS source_id
       FROM lane_${lane}_scan`
    );
    if (lane === 'explore') {
      candidateBranches.push(
        `SELECT '${lane}' AS lane, id, author_id, category, heat, created_at,
                NULL AS source_id
         FROM lane_${lane}_ids`
      );
    } else {
      // First choose at most `need` unique posts, then expand the matching
      // provenance. Expanding before LIMIT lets two tags on one post consume
      // two candidate slots and hides the next post.
      candidateBranches.push(
        `SELECT '${lane}' AS lane, li.id, li.author_id, li.category, li.heat,
                li.created_at, ps.source_id
         FROM lane_${lane}_ids li
         JOIN post_sources ps ON ps.post_id = li.id
         JOIN lane_${lane}_sources ls ON ls.source_id = ps.source_id`
      );
    }
  }

  // D1 allows only five terms in one compound SELECT. Keep each lane's union
  // in its own CTE, then make the final union a small fixed shape: candidates,
  // metadata, invalidations and covered-since.
  if (candidateBranches.length > 0) {
    ctes.push(`candidate_rows AS (${candidateBranches.join('\nUNION ALL\n')})`);
    branches.push(
      `SELECT lane, id, author_id, category, heat, created_at, source_id
       FROM candidate_rows`
    );
  }
  if (metadataBranches.length > 0) {
    ctes.push(`candidate_meta AS (${metadataBranches.join('\nUNION ALL\n')})`);
    branches.push(
      `SELECT lane, id, author_id, category, heat, created_at, source_id
       FROM candidate_meta`
    );
  }

  const policy = policyPosition(cursors.policy, now);
  // Nothing to reconcile against, so nothing is queried: a first sync has an
  // empty reservoir and an expired one is being thrown away wholesale.
  const since = policy.since;

  if (since !== null) {
    const at = bind(since);
    // One past the cap, which is how overflow is detected rather than assumed.
    const cap = bind(CANDIDATE_INVALIDATIONS_MAX + 1);
    invalidationBranches.push(
      `SELECT 'hidden' AS lane, id AS id, ${PADDING}
       FROM (SELECT id FROM posts WHERE hidden_at >= ${at} ORDER BY hidden_at LIMIT ${cap})`,
      `SELECT 'deleted' AS lane, post_id AS id, ${PADDING}
       FROM (SELECT post_id FROM post_deletions WHERE deleted_at >= ${at}
             ORDER BY deleted_at LIMIT ${cap})`,
      `SELECT 'blocked' AS lane, blocked_id AS id, ${PADDING}
       FROM (SELECT blocked_id FROM blocks
             WHERE blocker_id = ${viewer()} AND created_at >= ${at}
             ORDER BY created_at LIMIT ${cap})`
    );
    ctes.push(`candidate_invalidations AS (${invalidationBranches.join('\nUNION ALL\n')})`);
    branches.push(
      `SELECT lane, id, author_id, category, heat, created_at, source_id
       FROM candidate_invalidations`
    );
  }

  // Always last, always present: `coveredSince` is the one value a response
  // cannot omit, because a lane that reports `exhausted` without saying where
  // the archive stops is telling the client the archive is empty.
  //
  // It rides in the `created_at` column, which is the only union slot already
  // typed as a timestamp. Every branch names its columns because a compound
  // SELECT takes them from whichever term comes first.
  branches.push(
    `SELECT 'covered' AS lane, NULL AS id, NULL AS author_id, NULL AS category,
            NULL AS heat, ${coveredSinceSql(bind(HOT_WINDOW_SINCE_KEY))} AS created_at,
            NULL AS source_id`
  );

  const sql =
    '/* candidate-supply-query */\n' +
    (ctes.length > 0 ? `WITH ${ctes.join(',\n')}\n` : '') +
    branches.join('\nUNION ALL\n');
  const { results } = await store.db
    .prepare(sql)
    .bind(...params)
    .all<SupplyRow>();

  const rows = new Map<string, SupplyRow[]>();
  for (const row of results) {
    const bucket = rows.get(row.lane);
    if (bucket) bucket.push(row);
    else rows.set(row.lane, [row]);
  }

  const coveredSince = rows.get('covered')?.[0]?.created_at ?? null;
  const excluded = new Set(request.exclude ?? []);

  const lanes = {} as Record<CandidateLane, LaneWindow>;
  for (const lane of CANDIDATE_LANES) {
    if (!possible[lane]) {
      lanes[lane] = {
        candidates: [],
        nextCursor: null,
        exhausted: true,
        coveredSince,
      };
      continue;
    }
    if (need[lane] === 0) {
      // Not asked for, so nothing was learned: the cursor comes back untouched
      // and exhaustion stays unclaimed.
      lanes[lane] = {
        candidates: [],
        nextCursor: cursors[lane] ?? null,
        exhausted: false,
        coveredSince,
      };
      continue;
    }

    const grouped = new Map<string, { candidate: PostCandidate; sourceIds: Set<string> }>();
    for (const row of rows.get(lane) ?? []) {
      const candidate = toLaneCandidate(row);
      if (!candidate) continue;
      let entry = grouped.get(candidate.id);
      if (!entry) {
        entry = { candidate, sourceIds: new Set() };
        grouped.set(candidate.id, entry);
      }
      if (row.source_id) entry.sourceIds.add(row.source_id);
    }
    const selected = [...grouped.values()]
      .map(({ candidate, sourceIds }) => ({
        ...candidate,
        sourceIds: [...sourceIds].sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const meta = rows.get(`meta:${lane}`)?.[0];
    const inspected = meta?.created_at ?? 0;
    const scanBoundary = meta?.id ?? null;
    // A short eligible page is exhausted only when the bounded hot scan itself
    // came back short. At the ceiling there may be a sparse match immediately
    // behind it, so return the inspected boundary and let the next call advance.
    // A full page remains conservatively unexhausted even if it happened to end
    // exactly at the archive edge.
    const exhausted = selected.length < need[lane] && inspected < scanBudgets[lane];
    const nextCursor = exhausted
      ? null
      : selected.length >= need[lane]
        ? (selected.at(-1)?.id ?? scanBoundary)
        : scanBoundary;

    lanes[lane] = {
      // `exclude` is filtered after the LIMIT on purpose. In the WHERE clause it
      // would make the scan read *past* the excluded rows to fill `need`,
      // turning a bandwidth saving into rows read — and rows read is the budget
      // being defended. The cursor is what prevents repeats; this only keeps
      // duplicates out of the body fetch.
      candidates: selected.filter((candidate) => !excluded.has(candidate.id)),
      nextCursor,
      exhausted,
      coveredSince,
    };
  }

  const hidden = rows.get('hidden') ?? [];
  const deleted = rows.get('deleted') ?? [];
  const blocked = rows.get('blocked') ?? [];
  const overflow = hidden.length + deleted.length + blocked.length > CANDIDATE_INVALIDATIONS_MAX;
  const resetReservoir = policy.reset || overflow;

  return {
    lanes,
    invalidations: resetReservoir
      ? // Not truncated and dressed up as complete: the client is told to drop
        // the whole reservoir, which is the only honest answer to a list we
        // know is short.
        { postIds: [], authorIds: [], resetReservoir: true }
      : {
          postIds: [...hidden, ...deleted].flatMap((row) => (row.id ? [row.id] : [])),
          authorIds: blocked.flatMap((row) => (row.id ? [row.id] : [])),
          resetReservoir: false,
        },
    // Read before the query, so an event written while it ran is re-sent next
    // sync rather than skipped. Duplicate invalidations are free; missed ones
    // leave a deleted post on somebody's screen.
    policyCursor: `${CANDIDATE_POLICY_VERSION}:${now}`,
    coveredSince,
  };
}
