import type { ReactionCounts, ReactionKind } from '@repo/core';
import { emptyReactionCounts, isReactionKind } from '@repo/core';
import { reactionKey, reactionPrefix, userIdFromReactionKey } from './keys';

// One zero-byte object per (post, user). The kind rides in customMetadata, so a
// single `list()` per post yields both the counts and the caller's own reaction
// without fetching anything.
//
// There is no counter object anywhere. Counters in R2 would need a read-modify-
// write with conditional puts and would still drift under concurrency; one key
// per user cannot race with itself, and reacting twice is idempotent by
// construction.
//
// Cost: one `list()` per post in a feed page (issued in parallel). Fine at this
// size. If a page ever needs to be cheaper than that, the fix is a Durable
// Object or D1 for counts — not a denormalised blob in this bucket.

export interface PostReactions {
  counts: ReactionCounts;
  /** The caller's own reaction, or `null`. */
  viewer: ReactionKind | null;
}

export function emptyPostReactions(): PostReactions {
  return { counts: emptyReactionCounts(), viewer: null };
}

/**
 * `viewerId` is null for a guest: the counts are public and still read, but
 * there is nobody whose own reaction could be highlighted. The key comparison
 * below never matches null, so this needs no special case.
 */
export async function readReactions(
  bucket: R2Bucket,
  postId: string,
  viewerId: string | null
): Promise<PostReactions> {
  const result = emptyPostReactions();
  const prefix = reactionPrefix(postId);
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({
      prefix,
      limit: 1000,
      cursor,
      include: ['customMetadata'],
    });

    for (const object of listed.objects) {
      const kind = object.customMetadata?.k;
      if (!isReactionKind(kind)) continue;
      result.counts[kind] += 1;
      if (userIdFromReactionKey(object.key) === viewerId) result.viewer = kind;
    }

    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return result;
}

export async function readReactionsFor(
  bucket: R2Bucket,
  postIds: readonly string[],
  viewerId: string | null
): Promise<Map<string, PostReactions>> {
  const entries = await Promise.all(
    postIds.map(async (id) => [id, await readReactions(bucket, id, viewerId)] as const)
  );
  return new Map(entries);
}

/** `kind: null` removes the caller's reaction. Both directions are idempotent. */
export async function setReaction(
  bucket: R2Bucket,
  postId: string,
  userId: string,
  kind: ReactionKind | null
): Promise<void> {
  const key = reactionKey(postId, userId);
  if (kind === null) {
    await bucket.delete(key);
    return;
  }
  await bucket.put(key, '', { customMetadata: { k: kind } });
}

export async function deleteReactionsFor(bucket: R2Bucket, postId: string): Promise<void> {
  const prefix = reactionPrefix(postId);
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({ prefix, limit: 1000, cursor });
    if (listed.objects.length > 0) {
      await bucket.delete(listed.objects.map((object) => object.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}
