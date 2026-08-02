// R2 key layout. R2 is object storage, not a database — so the key *is* the
// index and there is no separate index object to keep consistent.
//
//   posts/<postId>.json          the post body
//   reactions/<postId>/<userId>  zero-byte object, kind in customMetadata
//   users/<userId>.json          the anonymous account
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
export const USERS_PREFIX = 'users/';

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
