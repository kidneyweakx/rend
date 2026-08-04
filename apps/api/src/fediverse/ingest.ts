// Turning somebody else's fediverse post into a xrend post.
//
// This is the part that needs the most care, because it is the one place xrend
// publishes words it did not receive from their author. Three rules:
//
//  1. **A hot post is not imported at all.** xrend does not cool down an argument
//     and repost it; it declines to carry it. Only calm and warm content comes
//     in, and warm content gets the same cooler a local post would.
//  2. **The original is always kept and always linked.** `originalText` holds the
//     text exactly as it arrived and `remote.url` points at the canonical post,
//     so the card can show what the author actually wrote. Cooling someone
//     else's sentence and hiding the real one would be putting words in their
//     mouth.
//  3. **The category is declared by the operator per source, never inferred.**
//     A `#caturday` source is 貓狗卡路里 because someone said so in config.
//
// Only public, non-sensitive, non-boosted posts are eligible; anything with a
// content warning is skipped rather than un-warned.

import { POST_MAX_LENGTH, analyzeHeat, checkTopics, soften } from '@repo/core';
import type { PostCategory, RemoteOrigin } from '@repo/core';
import type { StoredPost } from '../storage/posts';
import { createPostId } from '../storage/posts';

/** The subset of a remote note ingest needs, already normalised. */
export interface RemoteNote {
  /** ActivityPub object id — the dedupe key. */
  objectId: string;
  url: string;
  handle: string;
  host: string;
  /** Plain text; HTML has already been stripped. */
  text: string;
  topics: string[];
  createdAt: number;
}

export type IngestSkipReason =
  | 'empty'
  | 'too_hot'
  | 'already_ingested'
  | 'not_public'
  | 'sensitive'
  | 'boost';

export type IngestResult =
  | { ok: true; post: StoredPost }
  | { ok: false; reason: IngestSkipReason };

/**
 * xrend's author id for a remote account.
 *
 * Namespaced so it can never collide with a local `u_<uuid>`, and stable per
 * remote handle so the ranker's author-rotation treats one remote poster as one
 * person.
 */
export function remoteAuthorId(handle: string): string {
  return `remote:${handle}`;
}

function truncate(text: string): string {
  if ([...text].length <= POST_MAX_LENGTH) return text;
  // Visibly cut, never silently. The full text stays in `originalText` and the
  // card links to the canonical post.
  return `${[...text].slice(0, POST_MAX_LENGTH - 1).join('')}…`;
}

/**
 * `allowRaw` — 暴力模式 is on for somebody, so a hot post comes in instead of
 * being refused.
 *
 * It is imported *uncooled*, not cooled-and-relabelled: `text` stays the words
 * the author wrote, `softenedBy` is `'none'`, and `heat` is the real reading.
 * Rewriting it and calling it softened would be the version of this that lies.
 *
 * The post is marked `raw`, and every read path filters those out unless the
 * account asking has the mode on. This changes what an opted-in account can
 * *see*; it changes nothing about what anyone may publish — the compose 422 on
 * a hot draft is untouched, and so is 宵夜模式.
 */
export function ingestNote(
  note: RemoteNote,
  category: PostCategory,
  { allowRaw = false }: { allowRaw?: boolean } = {}
): IngestResult {
  const text = note.text.trim();
  if (!text) return { ok: false, reason: 'empty' };

  // Checked before softening: the question is whether the *original* is a fight,
  // not whether we could rephrase it into something that looks calm.
  const heat = analyzeHeat(text);
  if (heat.level === 'hot') {
    if (!allowRaw) return { ok: false, reason: 'too_hot' };

    const body = truncate(text);
    return {
      ok: true,
      post: {
        id: createPostId(Number.isFinite(note.createdAt) ? note.createdAt : Date.now()),
        authorId: remoteAuthorId(note.handle),
        text: body,
        originalText: text,
        category,
        // The genuine reading of the genuine text. The card damps it visually
        // on the strength of this, which only works if it is not softened.
        heat: analyzeHeat(body),
        softenedBy: 'none',
        createdAt: Number.isFinite(note.createdAt) ? note.createdAt : Date.now(),
        topics: checkTopics(note.topics).topics,
        remote: {
          objectId: note.objectId,
          handle: note.handle,
          host: note.host,
          url: note.url,
        },
        raw: true,
      },
    };
  }

  const body = truncate(text);
  const result = soften(body);
  const changed = result.changes.length > 0;

  const remote: RemoteOrigin = {
    objectId: note.objectId,
    handle: note.handle,
    host: note.host,
    url: note.url,
  };

  const createdAt = Number.isFinite(note.createdAt) ? note.createdAt : Date.now();

  return {
    ok: true,
    post: {
      id: createPostId(createdAt),
      authorId: remoteAuthorId(note.handle),
      text: result.text,
      // Always kept for a remote post, whether or not the cooler fired — this is
      // somebody else's writing and the real version has to stay reachable.
      originalText: text,
      category,
      heat: result.residualHeat,
      softenedBy: changed ? result.engine : 'none',
      createdAt,
      topics: checkTopics(note.topics).topics,
      remote,
    },
  };
}
