// What is left of the R2 key layout, now that D1 holds the indexes.
//
//   posts/<postId>.json   the archived body, and the only thing R2 still holds
//                         about a post
//
// `authors/`, `srcposts/`, `users/`, `fediverse/usernames/`, `reactions/` and
// `blocks/` are gone. Each existed to answer a question — whose posts are
// these, who reacted, who is blocked — that object storage can only answer by
// making the key *be* the index, which is why counting three reactions on a
// feed page cost twenty `list()` calls. Those are tables now, and a table is
// not something a write path can forget to keep in sync. See spec.md §2.1.
//
// The post id keeps its shape. The inverted, zero-padded timestamp is no longer
// needed to make `list()` return newest-first, but it is still what makes
// ascending id mean descending time in every D1 query, and what lets a feed
// cursor stay the single opaque string the wire already carries. It is also
// embedded in URLs other servers have fetched and cached, so it could not
// change regardless.

/** ~year 2286 in epoch ms. Fixed forever: changing it re-orders every id. */
const TS_SPAN = 10_000_000_000_000;
const TS_DIGITS = 14;

const POSTS_PREFIX = 'posts/';

const POST_ID_RE = /^(\d{14})-([0-9a-f]{8})$/;

function randomSuffix(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** `09998234567890-1a2b3c4d` — sorts newest-first, carries its own timestamp. */
export function newPostId(createdAt: number): string {
  const inverted = Math.max(0, TS_SPAN - Math.floor(createdAt));
  return `${inverted.toString().padStart(TS_DIGITS, '0')}-${randomSuffix()}`;
}

/**
 * Every post id whose timestamp falls in `[oldest, newest]` sorts inside
 * `[from, to)`. Lets a time window become a range on an id-keyed index — e.g.
 * `post_sources_source (source_id, post_id)` — instead of a filter after it.
 *
 * `to` ends in `.` because it sorts after the `-` that separates the timestamp
 * from the random suffix, so every suffix of the oldest timestamp is included.
 */
export function postIdRange(oldest: number, newest: number): { from: string; to: string } {
  const pad = (createdAt: number) =>
    Math.max(0, TS_SPAN - Math.floor(createdAt))
      .toString()
      .padStart(TS_DIGITS, '0');
  return { from: pad(newest), to: `${pad(oldest)}.` };
}

export function postIdCreatedAt(postId: string): number | null {
  const match = POST_ID_RE.exec(postId);
  if (!match?.[1]) return null;
  return TS_SPAN - Number.parseInt(match[1], 10);
}

export function isPostId(value: string): boolean {
  return POST_ID_RE.test(value);
}

export function postKey(postId: string): string {
  return `${POSTS_PREFIX}${postId}.json`;
}
