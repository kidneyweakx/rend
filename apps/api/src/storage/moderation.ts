// Reports and blocks in R2.
//
//   reports/<postId>/<reporterId>   one row per person per post
//   blocks/<blockerId>/<blockedId>  one row per direction
//
// Both are keyed so the thing we need to count is the number of *keys*, which
// means counting is a `list` and never a read-modify-write. That is also what
// makes them idempotent: reporting twice or blocking twice writes the same key
// again and changes nothing.

import type { ReportReason } from '@repo/core';

export interface StoredReport {
  postId: string;
  reporterId: string;
  reason: ReportReason;
  note: string | null;
  createdAt: number;
}

const REPORTS_PREFIX = 'reports/';
const BLOCKS_PREFIX = 'blocks/';

function reportKey(postId: string, reporterId: string): string {
  return `${REPORTS_PREFIX}${postId}/${reporterId}`;
}

function blockKey(blockerId: string, blockedId: string): string {
  return `${BLOCKS_PREFIX}${blockerId}/${blockedId}`;
}

export async function putReport(bucket: R2Bucket, report: StoredReport): Promise<void> {
  await bucket.put(reportKey(report.postId, report.reporterId), JSON.stringify(report), {
    httpMetadata: { contentType: 'application/json' },
    // On the key so `countReporters` never has to open the objects.
    customMetadata: { r: report.reason },
  });
}

/** Distinct people who reported this post. One row each, so this is just a count. */
export async function countReporters(bucket: R2Bucket, postId: string): Promise<number> {
  let total = 0;
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({
      prefix: `${REPORTS_PREFIX}${postId}/`,
      limit: 1000,
      cursor,
    });
    total += listed.objects.length;
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return total;
}

/**
 * Why a post was reported, for the operator deciding what to do about it.
 *
 * Reporter ids are deliberately dropped. Judging the content does not need to
 * know who objected, and one row per person per post already guarantees that a
 * count of three means three different people — which is the only thing the
 * identities would have been used to establish.
 */
export interface ReportDetail {
  reason: ReportReason;
  note: string | null;
  createdAt: number;
}

export async function listReportsFor(bucket: R2Bucket, postId: string): Promise<ReportDetail[]> {
  const prefix = `${REPORTS_PREFIX}${postId}/`;
  const details: ReportDetail[] = [];
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({ prefix, limit: 1000, cursor });
    const loaded = await Promise.all(
      listed.objects.map(async (object) => {
        const body = await bucket.get(object.key);
        if (!body) return null;
        const parsed = (await body.json()) as Partial<StoredReport>;
        return parsed.reason
          ? {
              reason: parsed.reason,
              note: parsed.note ?? null,
              createdAt: parsed.createdAt ?? 0,
            }
          : null;
      })
    );
    for (const detail of loaded) if (detail) details.push(detail);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return details.sort((a, b) => a.createdAt - b.createdAt);
}

export async function deleteReportsFor(bucket: R2Bucket, postId: string): Promise<void> {
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({
      prefix: `${REPORTS_PREFIX}${postId}/`,
      limit: 1000,
      cursor,
    });
    if (listed.objects.length > 0) {
      await bucket.delete(listed.objects.map((object) => object.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

export async function blockUser(
  bucket: R2Bucket,
  blockerId: string,
  blockedId: string,
  now: number
): Promise<void> {
  await bucket.put(
    blockKey(blockerId, blockedId),
    JSON.stringify({ blockerId, blockedId, blockedAt: now }),
    { httpMetadata: { contentType: 'application/json' } }
  );
}

export async function unblockUser(
  bucket: R2Bucket,
  blockerId: string,
  blockedId: string
): Promise<void> {
  await bucket.delete(blockKey(blockerId, blockedId));
}

/**
 * Everyone this user has blocked.
 *
 * The ids are the last key segment, so this is one `list` with no reads — cheap
 * enough to call on every feed request, which is what lets blocking apply to
 * ranking rather than being a cosmetic filter in the app.
 */
/**
 * The viewer's block list, or an empty one for a guest.
 *
 * A guest has nobody blocked — not "we could not find out". Reaching R2 with a
 * null prefix to discover that would be one wasted `list()` per read request.
 */
export async function blockedIdsFor(
  bucket: R2Bucket,
  viewerId: string | null
): Promise<Set<string>> {
  if (!viewerId) return new Set();
  return listBlockedIds(bucket, viewerId);
}

export async function listBlockedIds(bucket: R2Bucket, blockerId: string): Promise<Set<string>> {
  const blocked = new Set<string>();
  const prefix = `${BLOCKS_PREFIX}${blockerId}/`;
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({ prefix, limit: 1000, cursor });
    for (const object of listed.objects) {
      const id = object.key.slice(prefix.length);
      if (id) blocked.add(id);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return blocked;
}

export interface StoredBlock {
  blockedId: string;
  blockedAt: number;
}

export async function listBlocks(bucket: R2Bucket, blockerId: string): Promise<StoredBlock[]> {
  const prefix = `${BLOCKS_PREFIX}${blockerId}/`;
  const blocks: StoredBlock[] = [];
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({ prefix, limit: 1000, cursor });
    const loaded = await Promise.all(
      listed.objects.map(async (object) => {
        const body = await bucket.get(object.key);
        if (!body) return null;
        const parsed = (await body.json()) as { blockedId?: string; blockedAt?: number };
        return typeof parsed.blockedId === 'string'
          ? { blockedId: parsed.blockedId, blockedAt: parsed.blockedAt ?? 0 }
          : null;
      })
    );
    for (const block of loaded) if (block) blocks.push(block);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return blocks.sort((a, b) => b.blockedAt - a.blockedAt);
}

/** Every block *by* this user, and every block *of* them. Used on account deletion. */
export async function deleteBlocksInvolving(
  bucket: R2Bucket,
  userId: string
): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({ prefix: BLOCKS_PREFIX, limit: 1000, cursor });
    for (const object of listed.objects) {
      const rest = object.key.slice(BLOCKS_PREFIX.length);
      const slash = rest.indexOf('/');
      if (slash < 0) continue;
      if (rest.slice(0, slash) === userId || rest.slice(slash + 1) === userId) {
        keys.push(object.key);
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return keys;
}
