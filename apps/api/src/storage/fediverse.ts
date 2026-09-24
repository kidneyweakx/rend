// Federation storage split.
//
//   D1 followers                                queried/listed/counted metadata
//   R2 fediverse/keys/<userId>.json             this actor's keypair
//   R2 fediverse/objects/<b64(objectId)>        remote note → local post id
//
// Remote object ids are URLs, so they are base64url-encoded before going into a
// key. The exact-key markers remain in R2: they are whole objects that are never
// scanned or sorted. That is also what makes ingest idempotent.

import type { Store } from './store';

export interface StoredFollower {
  actorId: string;
  /** Personal inbox. Delivery prefers `sharedInbox` when the server offers one. */
  inbox: string | null;
  sharedInbox: string | null;
  handle: string | null;
  followedAt: number;
}

export function encodeId(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function remoteObjectKey(objectId: string): string {
  return `fediverse/objects/${encodeId(objectId)}`;
}

/**
 * The second dedupe key: the canonical URL a remote post points at.
 *
 * The object id alone is not enough. Matters publishes each article twice — an
 * `Article` and a companion `Note` for Threads — with different ids and the
 * same `url`, and an account's outbox and a hashtag timeline can hand us the
 * same post under ids that differ by trailing slash or host casing. `outbox.ts`
 * collapses the pair inside a single read; this catches the same post arriving
 * in two different rounds, or through two different sources.
 */
export function remoteUrlKey(url: string): string {
  return `fediverse/urls/${encodeId(url)}`;
}

export async function addFollower(
  store: Store,
  userId: string,
  follower: StoredFollower
): Promise<void> {
  await store.db
    .prepare(
      `INSERT INTO followers
         (user_id, actor_id, inbox, shared_inbox, handle, followed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, actor_id) DO UPDATE SET
         inbox = excluded.inbox,
         shared_inbox = excluded.shared_inbox,
         handle = excluded.handle,
         followed_at = excluded.followed_at`
    )
    .bind(
      userId,
      follower.actorId,
      follower.inbox,
      follower.sharedInbox,
      follower.handle,
      follower.followedAt
    )
    .run();
}

export async function removeFollower(
  store: Store,
  userId: string,
  actorId: string
): Promise<void> {
  await store.db
    .prepare('DELETE FROM followers WHERE user_id = ? AND actor_id = ?')
    .bind(userId, actorId)
    .run();
}

export async function listFollowers(store: Store, userId: string): Promise<StoredFollower[]> {
  const { results } = await store.db
    .prepare(
      `SELECT actor_id, inbox, shared_inbox, handle, followed_at
       FROM followers
       WHERE user_id = ?
       ORDER BY followed_at, actor_id`
    )
    .bind(userId)
    .all<{
      actor_id: string;
      inbox: string | null;
      shared_inbox: string | null;
      handle: string | null;
      followed_at: number;
    }>();
  return results.map((row) => ({
    actorId: row.actor_id,
    inbox: row.inbox,
    sharedInbox: row.shared_inbox,
    handle: row.handle,
    followedAt: row.followed_at,
  }));
}

export async function countFollowers(store: Store, userId: string): Promise<number> {
  const row = await store.db
    .prepare('SELECT COUNT(*) AS n FROM followers WHERE user_id = ?')
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Account deletion summary plus explicit cleanup before the user row goes. */
export async function deleteFollowersFor(store: Store, userId: string): Promise<number> {
  const result = await store.db
    .prepare('DELETE FROM followers WHERE user_id = ?')
    .bind(userId)
    .run();
  return result.meta.changes ?? 0;
}

/** The local post id a remote object was ingested as, if we have seen it. */
export async function findIngestedPost(
  bucket: R2Bucket,
  objectId: string
): Promise<string | null> {
  const marker = await bucket.get(remoteObjectKey(objectId));
  if (!marker) return null;
  const parsed = (await marker.json()) as { postId?: string };
  return typeof parsed.postId === 'string' ? parsed.postId : null;
}

/**
 * Has this post already been imported, under either of its identities?
 *
 * Checks both keys because they catch different duplicates — see
 * {@link remoteUrlKey}. Two reads instead of one, which is the cheap half of
 * not showing somebody the same article twice.
 */
export async function findIngested(
  bucket: R2Bucket,
  objectId: string,
  url: string | null
): Promise<string | null> {
  const byObject = await findIngestedPost(bucket, objectId);
  if (byObject) return byObject;
  if (!url || url === objectId) return null;

  const marker = await bucket.get(remoteUrlKey(url));
  if (!marker) return null;
  const parsed = (await marker.json()) as { postId?: string };
  return typeof parsed.postId === 'string' ? parsed.postId : null;
}

export async function markIngested(
  bucket: R2Bucket,
  objectId: string,
  postId: string,
  url?: string | null
): Promise<void> {
  const body = JSON.stringify({ objectId, postId, url: url ?? null });
  await Promise.all([
    bucket.put(remoteObjectKey(objectId), body, {
      httpMetadata: { contentType: 'application/json' },
    }),
    ...(url && url !== objectId
      ? [bucket.put(remoteUrlKey(url), body, { httpMetadata: { contentType: 'application/json' } })]
      : []),
  ]);
}

/**
 * Drop both dedupe markers for a post that is no longer carried.
 *
 * Both, not just the object one. The URL marker used to be left behind, and it
 * is the one that outlives the post in practice: Matters' companion `Note` has
 * a different id and the same `url`, so the surviving URL marker would answer
 * "already imported" for a post that no longer exists — and the cron would
 * never bring it back even after the author restored it.
 */
export async function forgetIngested(
  bucket: R2Bucket,
  objectId: string,
  url?: string | null
): Promise<void> {
  await forgetIngestedMany(bucket, [{ objectId, url: url ?? null }]);
}

/** {@link forgetIngested} for many posts, in as few R2 calls as the API allows. */
export async function forgetIngestedMany(
  bucket: R2Bucket,
  refs: readonly { objectId: string; url: string | null }[]
): Promise<void> {
  const keys = refs.flatMap(({ objectId, url }) => [
    remoteObjectKey(objectId),
    ...(url && url !== objectId ? [remoteUrlKey(url)] : []),
  ]);
  // R2 takes at most 1000 keys per call.
  for (let i = 0; i < keys.length; i += 1000) {
    await bucket.delete(keys.slice(i, i + 1000));
  }
}
