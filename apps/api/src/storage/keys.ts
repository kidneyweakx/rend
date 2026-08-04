// R2 key layout. R2 is object storage, not a database — so the key *is* the
// index and there is no separate index object to keep consistent.
//
//   posts/<postId>.json          the post body
//   reactions/<postId>/<userId>  zero-byte object, kind in customMetadata
//   authors/<userId>/<postId>    zero-byte object, one per post written
//   users/<userId>.json          the anonymous account
//   srcposts/<sourceId>/<postId> zero-byte object, one per federated import
//
// A post id starts with an inverted, zero-padded timestamp, so
// `list({ prefix: 'posts/' })` — which R2 returns in lexicographic order —
// hands back the newest posts first with no sorting and no index write. The
// createdAt is recoverable from the id alone, which is why reaction keys can be
// derived from a bare post id.

/** ~year 2286 in epoch ms. Fixed forever: changing it re-orders every key. */
const TS_SPAN = 10_000_000_000_000;
const TS_DIGITS = 14;

export const POSTS_PREFIX = 'posts/';
export const REACTIONS_PREFIX = 'reactions/';
export const AUTHORS_PREFIX = 'authors/';
export const USERS_PREFIX = 'users/';
export const SOURCE_POSTS_PREFIX = 'srcposts/';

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

export function postIdFromKey(key: string): string | null {
  if (!key.startsWith(POSTS_PREFIX) || !key.endsWith('.json')) return null;
  const id = key.slice(POSTS_PREFIX.length, -'.json'.length);
  return isPostId(id) ? id : null;
}

export function reactionPrefix(postId: string): string {
  return `${REACTIONS_PREFIX}${postId}/`;
}

export function reactionKey(postId: string, userId: string): string {
  return `${reactionPrefix(postId)}${userId}`;
}

export function userIdFromReactionKey(key: string): string | null {
  const slash = key.lastIndexOf('/');
  if (slash < 0 || slash === key.length - 1) return null;
  return key.slice(slash + 1);
}

export function userKey(userId: string): string {
  return `${USERS_PREFIX}${userId}.json`;
}

/**
 * `authors/<userId>/` — every post one account wrote, newest first.
 *
 * Authorship is already in each post's customMetadata, so 「我的貼文」*could* be
 * a filtered scan of `posts/` the way account deletion does it. The reason this
 * index exists anyway is paging: a filtered scan runs out of page budget before
 * it fills a screen for anyone whose posts are a small fraction of the archive,
 * and the honest thing to render then is 「只找了最近 N 則」— which is a fine
 * answer for search and a bad one for a list of your own writing.
 *
 * Written by `putPost`, so no creation path can forget to.
 */
export function authorPrefix(userId: string): string {
  return `${AUTHORS_PREFIX}${userId}/`;
}

export function authorLinkKey(userId: string, postId: string): string {
  return `${authorPrefix(userId)}${postId}`;
}

/**
 * Split on the *last* slash, not the first: a federated author id is
 * `remote:@someone@mastodon.social`, and while none seen so far contains a
 * slash, the post id provably cannot — so counting from the right is the segment
 * that is actually guaranteed.
 */
/**
 * `srcposts/<sourceId>/` — everything one 聯邦來源 pulled in, newest first.
 *
 * Lives here rather than next to the rest of the subscription storage because
 * `putPost` writes it, and a post module importing a sources module that
 * imports the readers that import the post module is a cycle. The key layout is
 * the thing every layer is allowed to know.
 */
export function sourcePostPrefix(sourceId: string): string {
  return `${SOURCE_POSTS_PREFIX}${sourceId}/`;
}

export function sourcePostKey(sourceId: string, postId: string): string {
  return `${sourcePostPrefix(sourceId)}${postId}`;
}

export function parseAuthorLinkKey(key: string): { userId: string; postId: string } | null {
  if (!key.startsWith(AUTHORS_PREFIX)) return null;
  const rest = key.slice(AUTHORS_PREFIX.length);
  const slash = rest.lastIndexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  const postId = rest.slice(slash + 1);
  return isPostId(postId) ? { userId: rest.slice(0, slash), postId } : null;
}
