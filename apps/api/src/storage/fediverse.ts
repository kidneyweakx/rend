// R2 keys for the federation side.
//
//   fediverse/keys/<userId>.json                this actor's keypair
//   fediverse/followers/<userId>/<b64(actor)>   who follows this actor
//   fediverse/objects/<b64(objectId)>           remote note → local post id
//
// Remote object ids are URLs, so they are base64url-encoded before going into a
// key. That is also what makes ingest idempotent: polling the same hashtag twice
// finds the marker and stops.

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

export function followerKey(userId: string, actorId: string): string {
  return `fediverse/followers/${userId}/${encodeId(actorId)}`;
}

export function followerPrefix(userId: string): string {
  return `fediverse/followers/${userId}/`;
}

export function remoteObjectKey(objectId: string): string {
  return `fediverse/objects/${encodeId(objectId)}`;
}

export async function addFollower(
  bucket: R2Bucket,
  userId: string,
  follower: StoredFollower
): Promise<void> {
  await bucket.put(followerKey(userId, follower.actorId), JSON.stringify(follower), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function removeFollower(
  bucket: R2Bucket,
  userId: string,
  actorId: string
): Promise<void> {
  await bucket.delete(followerKey(userId, actorId));
}

export async function listFollowers(bucket: R2Bucket, userId: string): Promise<StoredFollower[]> {
  const followers: StoredFollower[] = [];
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({
      prefix: followerPrefix(userId),
      limit: 1000,
      cursor,
    });
    const loaded = await Promise.all(
      listed.objects.map(async (object) => {
        const body = await bucket.get(object.key);
        return body ? ((await body.json()) as StoredFollower) : null;
      })
    );
    for (const follower of loaded) if (follower) followers.push(follower);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return followers;
}

export async function countFollowers(bucket: R2Bucket, userId: string): Promise<number> {
  let total = 0;
  let cursor: string | undefined;
  do {
    const listed: R2Objects = await bucket.list({
      prefix: followerPrefix(userId),
      limit: 1000,
      cursor,
    });
    total += listed.objects.length;
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return total;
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

export async function markIngested(
  bucket: R2Bucket,
  objectId: string,
  postId: string
): Promise<void> {
  await bucket.put(remoteObjectKey(objectId), JSON.stringify({ objectId, postId }), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function forgetIngested(bucket: R2Bucket, objectId: string): Promise<void> {
  await bucket.delete(remoteObjectKey(objectId));
}
