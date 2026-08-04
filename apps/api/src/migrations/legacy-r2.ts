// One-time production bridge from the original all-R2 layout.
//
// The live bucket predates D1 and already contains archived post bodies. A
// schema-only cutover would make those posts disappear from every list while
// their ingest markers prevent the cron from importing them again. This module
// pages the existing `posts/` objects and publishes only their D1 rows/topic
// links. It never rewrites or deletes R2, so the old Worker remains healthy
// until traffic is switched and the operation is safe to retry from page one.

import {
  HeatReportSchema,
  PostCategorySchema,
  RemoteOriginSchema,
} from '@repo/core';
import * as v from 'valibot';
import { preferredUsername } from '../fediverse/config';
import { isPostId } from '../storage/keys';
import { indexArchivedPost, type StoredPost } from '../storage/posts';
import type { Store } from '../storage/store';

const POSTS_PREFIX = 'posts/';
const JSON_SUFFIX = '.json';

const LegacyStoredPostSchema = v.object({
  id: v.string(),
  authorId: v.pipe(v.string(), v.minLength(1)),
  text: v.string(),
  originalText: v.nullable(v.string()),
  category: PostCategorySchema,
  heat: HeatReportSchema,
  softenedBy: v.picklist(['none', 'rules', 'gemini-flash']),
  createdAt: v.pipe(v.number(), v.integer()),
  topics: v.optional(v.array(v.string()), []),
  remote: v.optional(v.nullable(RemoteOriginSchema), null),
  sourceId: v.optional(v.nullable(v.string()), null),
  raw: v.optional(v.boolean(), false),
  hiddenAt: v.optional(v.nullable(v.pipe(v.number(), v.integer())), null),
});

function postIdFromLegacyKey(key: string): string | null {
  if (!key.startsWith(POSTS_PREFIX) || !key.endsWith(JSON_SUFFIX)) return null;
  const id = key.slice(POSTS_PREFIX.length, -JSON_SUFFIX.length);
  return isPostId(id) ? id : null;
}

export interface LegacyPostBackfillPage {
  indexed: number;
  skipped: { key: string; reason: string }[];
  nextCursor: string | null;
}

/** One bounded R2 page. The caller follows `nextCursor` until it is null. */
export async function backfillLegacyPostPage(
  store: Store,
  cursor?: string,
  limit = 50
): Promise<LegacyPostBackfillPage> {
  const page = await store.bucket.list({
    prefix: POSTS_PREFIX,
    cursor,
    limit: Math.min(100, Math.max(1, Math.floor(limit))),
  });

  const skipped: LegacyPostBackfillPage['skipped'] = [];
  let indexed = 0;

  // Sequential D1 batches keep the migration predictable and well inside a
  // Worker's subrequest/concurrency budget. Production currently has only a
  // few hundred bodies, so throughput is not the limiting concern here.
  for (const entry of page.objects) {
    const keyId = postIdFromLegacyKey(entry.key);
    if (!keyId) {
      skipped.push({ key: entry.key, reason: 'invalid_key' });
      continue;
    }

    const object = await store.bucket.get(entry.key);
    if (!object) {
      skipped.push({ key: entry.key, reason: 'missing_body' });
      continue;
    }

    let raw: unknown;
    try {
      raw = await object.json();
    } catch {
      skipped.push({ key: entry.key, reason: 'invalid_json' });
      continue;
    }

    const parsed = v.safeParse(LegacyStoredPostSchema, raw);
    if (!parsed.success) {
      skipped.push({ key: entry.key, reason: 'invalid_post' });
      continue;
    }
    if (parsed.output.id !== keyId) {
      skipped.push({ key: entry.key, reason: 'id_mismatch' });
      continue;
    }

    await indexArchivedPost(store, parsed.output as StoredPost);
    indexed += 1;
  }

  return {
    indexed,
    skipped,
    nextCursor: page.truncated ? (page.cursor ?? null) : null,
  };
}

/* ── accounts, reactions, blocks, followers ──────────────────────────────── */

const USERS_PREFIX = 'users/';
const REACTIONS_PREFIX = 'reactions/';
const BLOCKS_PREFIX = 'blocks/';
const FOLLOWERS_PREFIX = 'fediverse/followers/';

const LegacyUserSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  createdAt: v.pipe(v.number(), v.integer()),
  tokenEpoch: v.optional(v.pipe(v.number(), v.integer()), 0),
  violentMode: v.optional(v.boolean(), false),
});

const LegacyBlockSchema = v.object({
  blockedAt: v.pipe(v.number(), v.integer()),
});

const LegacyFollowerSchema = v.object({
  actorId: v.pipe(v.string(), v.minLength(1)),
  inbox: v.optional(v.nullable(v.string()), null),
  sharedInbox: v.optional(v.nullable(v.string()), null),
  handle: v.optional(v.nullable(v.string()), null),
  followedAt: v.optional(v.pipe(v.number(), v.integer()), 0),
});

export interface LegacyAccountBackfill {
  users: number;
  blocks: number;
  followers: number;
  skipped: { key: string; reason: string }[];
}

export interface LegacyReactionBackfill {
  reactions: number;
  skipped: { key: string; reason: string }[];
}

/**
 * Run one insert, recording a constraint failure instead of dying on it.
 *
 * A production bucket has orphans — a reaction on a post that was later
 * deleted, a follower of an account that is gone — and those rows fail the
 * foreign keys the new schema has and the old layout did not. One of them
 * aborting an unpaged pass would mean the migration could never finish, so each
 * is skipped by name and the run continues. A pass that reports twelve skips is
 * useful; one that throws on the first is not.
 */
async function tryInsert(
  run: () => Promise<unknown>,
  key: string,
  skipped: { key: string; reason: string }[]
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    const message = String(error);
    skipped.push({
      key,
      reason: message.includes('FOREIGN KEY') ? 'orphan' : 'insert_failed',
    });
    return false;
  }
}

/**
 * Accounts and what hangs off them. **Run this first, before the post pass.**
 *
 * Posts were the visible half; this is the half whose absence is worse than
 * visible:
 *
 *   users      an account with no row cannot be read by `requireSession`, and
 *              its passkey resolves to a userId that then does not exist — so
 *              cutting over without this locks every existing account out of a
 *              credential that is still perfectly valid.
 *   blocks     a block that does not survive the cutover is a block silently
 *              lifted. Somebody would find the person they blocked back in
 *              their feed, having done nothing and been told nothing.
 *   followers  a remote follower that is not carried over stops receiving
 *              posts, and no `Undo` was ever sent — from their side the account
 *              simply goes quiet.
 *
 * `followers.user_id` references `users`, which is why they are in the same
 * pass and in this order. Reactions are *not* here: they reference `posts`, so
 * they are their own pass that runs last — see `backfillLegacyReactions`.
 *
 * Unpaged on purpose. These are small — an instance with enough accounts to
 * need a cursor has enough accounts that it should not be migrated by a
 * one-shot script — and one pass either finishes or is retried whole. Reports
 * are not here either: they stayed in R2 (see `storage/moderation.ts`).
 *
 * Idempotent and read-only against R2, same as the post pass.
 */
export async function backfillLegacyAccounts(store: Store): Promise<LegacyAccountBackfill> {
  const skipped: LegacyAccountBackfill['skipped'] = [];
  const summary: LegacyAccountBackfill = { users: 0, blocks: 0, followers: 0, skipped };

  for await (const key of listKeys(store, USERS_PREFIX)) {
    const body = await readJson(store, key, skipped);
    if (!body) continue;

    const parsed = v.safeParse(LegacyUserSchema, body);
    if (!parsed.success) {
      skipped.push({ key, reason: 'invalid_user' });
      continue;
    }
    const user = parsed.output;

    // `username` is derived, not stored — it used to live in a separate
    // `fediverse/usernames/` object that the D1 layout replaced with this
    // column, so it is recomputed rather than read.
    await store.db
      .prepare(
        'INSERT INTO users (id, username, created_at, token_epoch, violent_mode)' +
          ' VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING'
      )
      .bind(
        user.id,
        preferredUsername(user.id),
        user.createdAt,
        user.tokenEpoch,
        user.violentMode ? 1 : 0
      )
      .run();
    summary.users += 1;
  }

  // Unlike reactions, a legacy block carried its data in the object body rather
  // than in customMetadata, so this one has to read.
  for await (const key of listKeys(store, BLOCKS_PREFIX)) {
    const rest = key.slice(BLOCKS_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || slash === rest.length - 1) {
      skipped.push({ key, reason: 'invalid_block' });
      continue;
    }

    const parsed = v.safeParse(LegacyBlockSchema, await readJson(store, key, skipped));
    // The key is the block; the body only carries when. A body that did not
    // survive still leaves a real block, so it goes in with 0 — that sorts it
    // to the bottom of 封鎖名單, which matters far less than it being there.
    await store.db
      .prepare(
        'INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)' +
          ' ON CONFLICT (blocker_id, blocked_id) DO NOTHING'
      )
      .bind(rest.slice(0, slash), rest.slice(slash + 1), parsed.success ? parsed.output.blockedAt : 0)
      .run();
    summary.blocks += 1;
  }

  for await (const key of listKeys(store, FOLLOWERS_PREFIX)) {
    const rest = key.slice(FOLLOWERS_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) {
      skipped.push({ key, reason: 'invalid_follower' });
      continue;
    }

    const body = await readJson(store, key, skipped);
    if (!body) continue;

    const parsed = v.safeParse(LegacyFollowerSchema, body);
    if (!parsed.success) {
      skipped.push({ key, reason: 'invalid_follower' });
      continue;
    }
    const follower = parsed.output;

    const inserted = await tryInsert(
      () =>
        store.db
          .prepare(
            'INSERT INTO followers (user_id, actor_id, inbox, shared_inbox, handle, followed_at)' +
              ' VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, actor_id) DO NOTHING'
          )
          .bind(
            rest.slice(0, slash),
            follower.actorId,
            follower.inbox,
            follower.sharedInbox,
            follower.handle,
            follower.followedAt
          )
          .run(),
      key,
      skipped
    );
    if (inserted) summary.followers += 1;
  }

  return summary;
}

/**
 * Reactions. **Run this last**, after the post pass.
 *
 * `reactions.post_id` references `posts`, so every row here needs its post
 * already indexed. Rows whose post is gone are reported as `orphan` rather than
 * stopping the run — a bucket this old has reactions on posts deleted back when
 * nothing enforced that.
 *
 * Losing a reaction resets a count, which is wrong but not harmful, so this is
 * the pass that can be re-run at leisure.
 */
export async function backfillLegacyReactions(store: Store): Promise<LegacyReactionBackfill> {
  const skipped: LegacyReactionBackfill['skipped'] = [];
  const summary: LegacyReactionBackfill = { reactions: 0, skipped };

  // `reactions/<postId>/<userId>`, kind in customMetadata — so this needs the
  // listing's metadata but never the objects themselves.
  for await (const entry of listWithMeta(store, REACTIONS_PREFIX)) {
    const rest = entry.key.slice(REACTIONS_PREFIX.length);
    const slash = rest.indexOf('/');
    const kind = entry.meta?.k;
    if (slash <= 0 || !kind) {
      skipped.push({ key: entry.key, reason: 'invalid_reaction' });
      continue;
    }

    const inserted = await tryInsert(
      () =>
        store.db
          .prepare(
            'INSERT INTO reactions (post_id, user_id, kind) VALUES (?, ?, ?)' +
              ' ON CONFLICT (post_id, user_id) DO UPDATE SET kind = excluded.kind'
          )
          .bind(rest.slice(0, slash), rest.slice(slash + 1), kind)
          .run(),
      entry.key,
      skipped
    );
    if (inserted) summary.reactions += 1;
  }

  return summary;
}

/** Every key under a prefix, paging until R2 says it is done. */
async function* listKeys(store: Store, prefix: string): AsyncGenerator<string> {
  let cursor: string | undefined;
  do {
    const page: R2Objects = await store.bucket.list({ prefix, cursor, limit: 1000 });
    for (const object of page.objects) yield object.key;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/** The same, with customMetadata — for the layouts that put the value in the key. */
async function* listWithMeta(
  store: Store,
  prefix: string
): AsyncGenerator<{ key: string; meta: Record<string, string> | undefined }> {
  let cursor: string | undefined;
  do {
    const page: R2Objects = await store.bucket.list({
      prefix,
      cursor,
      limit: 1000,
      include: ['customMetadata'],
    });
    for (const object of page.objects) yield { key: object.key, meta: object.customMetadata };
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

async function readJson(
  store: Store,
  key: string,
  skipped: { key: string; reason: string }[]
): Promise<unknown | null> {
  const object = await store.bucket.get(key);
  if (!object) {
    skipped.push({ key, reason: 'missing_body' });
    return null;
  }
  try {
    return await object.json();
  } catch {
    skipped.push({ key, reason: 'invalid_json' });
    return null;
  }
}
