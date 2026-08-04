// 訂閱的聯邦來源 — the registry of everywhere xrend is currently reading from
// on somebody's behalf, and who asked for each one.
//
//   sources/<sourceId>.json       the registration: category, and how the last
//                                 round went. `lastRunAt` is duplicated into
//                                 customMetadata so the scheduler can order a
//                                 whole registry by staleness without opening
//                                 a single object.
//   subs/<userId>/<sourceId>      zero-byte. What one account subscribes to.
//   srcsubs/<sourceId>/<userId>   zero-byte. Who subscribes to one source.
//   srcposts/<sourceId>/<postId>  zero-byte. What arrived from one source,
//                                 newest first for free — see keys.ts.
//
// Both subscription directions exist because both questions get asked and
// neither can be answered by scanning the other: the app needs one account's
// list on every open, and unsubscribing needs to know whether anyone is left
// before it stops polling a source. A source nobody subscribes to is
// deregistered — polling somebody else's server forever on behalf of a user who
// left is rude, and it spends the run budget the remaining sources need.

import type { PostCategory, SourceProblem, SourceRef } from '@repo/core';
import { formatSource, isPostCategory, parseSourceId, sourceId } from '@repo/core';
import { sourcePostPrefix } from './keys';

const SOURCES_PREFIX = 'sources/';
const SUBS_PREFIX = 'subs/';
const SOURCE_SUBS_PREFIX = 'srcsubs/';

export interface StoredSource {
  id: string;
  ref: SourceRef;
  /**
   * Which xrend category this source's posts land in.
   *
   * Declared once, by whoever registered the source. Later subscribers adopt it
   * rather than setting their own: the posts are shared, so two categories for
   * one source would mean the same post filed two ways depending on who looked.
   * Never inferred from content — the same rule the operator's sources follow.
   */
  category: PostCategory;
  addedAt: number;
  lastRunAt: number | null;
  lastImported: number | null;
  lastProblem: SourceProblem | null;
}

function sourceKey(id: string): string {
  return `${SOURCES_PREFIX}${id}.json`;
}

function subKey(userId: string, id: string): string {
  return `${SUBS_PREFIX}${userId}/${id}`;
}

export function subPrefix(userId: string): string {
  return `${SUBS_PREFIX}${userId}/`;
}

function sourceSubKey(id: string, userId: string): string {
  return `${SOURCE_SUBS_PREFIX}${id}/${userId}`;
}

function sourceSubPrefix(id: string): string {
  return `${SOURCE_SUBS_PREFIX}${id}/`;
}

/**
 * Recover the source id from a `subs/<userId>/<sourceId>` key.
 *
 * Split on the *first* slash after the prefix: a user id is `u_<uuid>` and
 * provably has none, while a source id can contain anything `encodeURIComponent`
 * leaves alone. Counting from the left is the boundary that is guaranteed —
 * the mirror image of `parseAuthorLinkKey`, which counts from the right for the
 * same kind of reason.
 */
function sourceIdFromSubKey(key: string): string | null {
  if (!key.startsWith(SUBS_PREFIX)) return null;
  const rest = key.slice(SUBS_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  return rest.slice(slash + 1);
}

function hydrate(raw: unknown, id: string): StoredSource | null {
  const stored = raw as Partial<StoredSource>;
  const ref = parseSourceId(id);
  if (!ref) return null;
  if (!isPostCategory(stored.category)) return null;
  return {
    id,
    ref,
    category: stored.category,
    addedAt: typeof stored.addedAt === 'number' ? stored.addedAt : 0,
    lastRunAt: typeof stored.lastRunAt === 'number' ? stored.lastRunAt : null,
    lastImported: typeof stored.lastImported === 'number' ? stored.lastImported : null,
    lastProblem: (stored.lastProblem as SourceProblem | undefined) ?? null,
  };
}

function toMeta(source: StoredSource): Record<string, string> {
  // `r` is what the scheduler sorts on. Kept in metadata so ordering a whole
  // registry by staleness costs one `list()` instead of one GET per source.
  return { r: String(source.lastRunAt ?? 0), c: source.category };
}

async function putSource(bucket: R2Bucket, source: StoredSource): Promise<void> {
  await bucket.put(sourceKey(source.id), JSON.stringify(source), {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: toMeta(source),
  });
}

export async function getSource(bucket: R2Bucket, id: string): Promise<StoredSource | null> {
  const object = await bucket.get(sourceKey(id));
  if (!object) return null;
  return hydrate(await object.json(), id);
}

/**
 * Register a source if it is new, and return the standing registration either
 * way.
 *
 * First writer declares the category. A second subscriber adopting it rather
 * than overwriting is what keeps one source from being two categories at once —
 * the caller is expected to show the adopted category rather than the one it
 * asked for.
 */
export async function registerSource(
  bucket: R2Bucket,
  ref: SourceRef,
  category: PostCategory,
  now: number
): Promise<StoredSource> {
  const id = sourceId(ref);
  const existing = await getSource(bucket, id);
  if (existing) return existing;

  const created: StoredSource = {
    id,
    ref,
    category,
    addedAt: now,
    lastRunAt: null,
    lastImported: null,
    lastProblem: null,
  };
  await putSource(bucket, created);
  return created;
}

/** Record how a round went, so the UI can say 「上次抓到 3 則」 or why not. */
export async function recordSourceRun(
  bucket: R2Bucket,
  id: string,
  result: { imported: number; problem: SourceProblem | null },
  now: number
): Promise<void> {
  const existing = await getSource(bucket, id);
  if (!existing) return;
  await putSource(bucket, {
    ...existing,
    lastRunAt: now,
    lastImported: result.imported,
    lastProblem: result.problem,
  });
}

export async function subscribe(
  bucket: R2Bucket,
  userId: string,
  ref: SourceRef,
  category: PostCategory,
  now: number
): Promise<StoredSource> {
  const source = await registerSource(bucket, ref, category, now);
  await Promise.all([
    bucket.put(subKey(userId, source.id), ''),
    bucket.put(sourceSubKey(source.id, userId), ''),
  ]);
  return source;
}

/**
 * Drop one account's subscription, and stop polling the source if that was the
 * last one.
 *
 * The registry entry goes but `srcposts/` does not: those posts are already in
 * the feed and in other people's topic pages, and orphaning the index would
 * make them unreachable by source while leaving them everywhere else.
 */
export async function unsubscribe(bucket: R2Bucket, userId: string, id: string): Promise<void> {
  await Promise.all([bucket.delete(subKey(userId, id)), bucket.delete(sourceSubKey(id, userId))]);

  const remaining = await bucket.list({ prefix: sourceSubPrefix(id), limit: 1 });
  if (remaining.objects.length === 0) await bucket.delete(sourceKey(id));
}

/** Everything one account subscribes to. Bounded by {@link MAX_SUBSCRIPTIONS}. */
export async function listSubscriptions(
  bucket: R2Bucket,
  userId: string
): Promise<StoredSource[]> {
  const listed = await bucket.list({ prefix: subPrefix(userId), limit: MAX_SUBSCRIPTIONS });
  const ids = listed.objects.flatMap((object) => {
    const id = sourceIdFromSubKey(object.key);
    return id ? [id] : [];
  });

  const sources = await Promise.all(ids.map((id) => getSource(bucket, id)));
  return sources.filter((source): source is StoredSource => source !== null);
}

export async function isSubscribed(
  bucket: R2Bucket,
  userId: string,
  id: string
): Promise<boolean> {
  return (await bucket.head(subKey(userId, id))) !== null;
}

export async function countSubscriptions(bucket: R2Bucket, userId: string): Promise<number> {
  const listed = await bucket.list({ prefix: subPrefix(userId), limit: MAX_SUBSCRIPTIONS + 1 });
  return listed.objects.length;
}

/**
 * How many sources one account may subscribe to.
 *
 * A ceiling rather than a business rule: every subscription is a recurring
 * request to somebody else's server, made in xrend's name and paid for out of
 * one shared cron budget. Someone who adds two hundred is not reading two
 * hundred, they are just making everyone else's sources wait longer.
 */
export const MAX_SUBSCRIPTIONS = 50;

export interface ScheduledSource extends StoredSource {
  label: string;
}

/**
 * The registered sources most overdue for a round, oldest run first.
 *
 * Ordering happens on `list()` metadata, so picking twelve sources out of a
 * registry of hundreds costs one call and no reads. Sources that have never run
 * sort first — a subscription that has not fetched anything yet is the one the
 * person who just added it is staring at.
 */
export async function dueSources(bucket: R2Bucket, wanted: number): Promise<ScheduledSource[]> {
  const entries: { id: string; lastRunAt: number }[] = [];
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({
      prefix: SOURCES_PREFIX,
      limit: 1000,
      cursor,
      include: ['customMetadata'],
    });
    for (const object of listed.objects) {
      if (!object.key.endsWith('.json')) continue;
      const id = object.key.slice(SOURCES_PREFIX.length, -'.json'.length);
      const lastRunAt = Number.parseInt(object.customMetadata?.r ?? '0', 10);
      entries.push({ id, lastRunAt: Number.isFinite(lastRunAt) ? lastRunAt : 0 });
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  entries.sort((a, b) => a.lastRunAt - b.lastRunAt);

  const due = await Promise.all(
    entries.slice(0, wanted).map(async (entry) => {
      const source = await getSource(bucket, entry.id);
      return source ? { ...source, label: formatSource(source.ref) } : null;
    })
  );
  return due.filter((source): source is ScheduledSource => source !== null);
}

/** How many sources are registered in total, for honest 「還有 N 個排隊」 copy. */
export async function countSources(bucket: R2Bucket): Promise<number> {
  let total = 0;
  let cursor: string | undefined;
  do {
    const listed: R2Objects = await bucket.list({ prefix: SOURCES_PREFIX, limit: 1000, cursor });
    total += listed.objects.length;
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return total;
}

export interface SourcePostWindow {
  postIds: string[];
  nextCursor: string | null;
}

/**
 * One source's posts, newest first.
 *
 * A single `list` per page with the prefix doing the filtering, same as
 * 「我的貼文」— so this never has to admit it only looked at part of the
 * archive. That matters more here than it looks: this list is the whole point
 * of subscribing, and 「只找了最近 N 則」 would be a strange thing to say about
 * a feed someone asked for by name.
 */
export async function listSourcePosts(
  bucket: R2Bucket,
  id: string,
  wanted: number,
  cursor?: string
): Promise<SourcePostWindow> {
  const listed: R2Objects = await bucket.list({
    prefix: sourcePostPrefix(id),
    limit: Math.min(1000, Math.max(1, wanted)),
    cursor,
  });

  const prefixLength = sourcePostPrefix(id).length;
  const postIds = listed.objects.flatMap((object) => {
    const postId = object.key.slice(prefixLength);
    return postId ? [postId] : [];
  });

  return { postIds, nextCursor: listed.truncated ? listed.cursor : null };
}

/**
 * Drop every subscription one account holds. For account deletion.
 *
 * Goes through `unsubscribe` rather than a bulk delete so that a source this
 * account was the last subscriber to stops being polled, instead of becoming a
 * registration nobody can see and nobody can remove — xrend would keep
 * requesting somebody else's server forever on behalf of a person who left.
 *
 * Reports truncation for the same reason every other scan in the deletion path
 * does: an account record that outlives its satellite data is retryable, and
 * one that is deleted with subscriptions still live is not.
 */
export async function forgetSubscriptions(
  bucket: R2Bucket,
  userId: string
): Promise<{ count: number; truncated: boolean }> {
  const listed = await bucket.list({ prefix: subPrefix(userId), limit: 1000 });
  const ids = listed.objects.flatMap((object) => {
    const id = sourceIdFromSubKey(object.key);
    return id ? [id] : [];
  });

  for (const id of ids) await unsubscribe(bucket, userId, id);
  return { count: ids.length, truncated: listed.truncated };
}
