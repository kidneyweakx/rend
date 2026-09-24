// Turning somebody else's fediverse post into something xrend will show.
//
// This is the part that needs the most care, because it is the one place xrend
// shows words it did not receive from their author. The rules:
//
//  1. **A hot post is not imported at all.** xrend does not cool down an argument
//     and repost it; it declines to carry it. Only calm and warm content comes
//     in, and warm content gets the same cooler a local post would.
//  2. **The original is always kept and always linked.** `originalText` holds the
//     text exactly as it arrived and `remote.url` points at the canonical post,
//     so the card can show what the author actually wrote. Cooling someone
//     else's sentence and hiding the real one would be putting words in their
//     mouth.
//  3. **The category is declared by a person per source, never inferred.**
//     A `#caturday` source is 貓狗卡路里 because someone said so.
//  4. **Pictures are referenced, never adopted.** An attachment is kept as a URL
//     on the author's own server, so it stays theirs.
//
// Only public, non-sensitive, non-boosted, top-level posts are eligible, and
// that half of the policy lives next to the parsing (`mastodon.ts`,
// `outbox.ts`) because each refusal is specific to a wire format. This file is
// the half that is about the words.
//
// It lives in core, not in the API, because there are two fetchers: the
// Worker's cron and the phone reading its own subscriptions. A post the device
// fetched itself has to clear exactly the bar a post the server fetched does —
// the same reason `soften()` lives here and not in either app.

import { analyzeHeat } from '../heat';
import type { PostCategory } from '../categories';
import type { HeatReport } from '../heat';
import type { PostImage, RemoteOrigin } from '../schemas';
import { POST_MAX_LENGTH } from '../schemas';
import { soften } from '../soften';
import { checkTopics } from '../topics';

/** The subset of a remote note ingest needs, already normalised. */
export interface RemoteNote {
  /** ActivityPub object id — the dedupe key. */
  objectId: string;
  url: string;
  handle: string;
  host: string;
  /**
   * The author's display name, when the read saw one. `null` when it did not —
   * never derived from the handle, which would just be the handle again.
   */
  displayName?: string | null;
  /** Plain text; HTML has already been stripped. */
  text: string;
  topics: string[];
  /**
   * Pictures on the origin instance, already validated by `attachments.ts`.
   *
   * Required rather than optional so a new way into xrend cannot quietly
   * arrive without deciding what to do about them. Empty is a fine answer — an
   * actor outbox often has nothing to give here.
   */
  images: PostImage[];
  createdAt: number;
}

export type IngestSkipReason =
  | 'empty'
  | 'too_hot'
  | 'already_ingested'
  | 'not_public'
  | 'sensitive'
  | 'boost';

/** Everything about an imported post except the ids its storage assigns. */
export interface PreparedRemotePost {
  text: string;
  originalText: string;
  category: PostCategory;
  heat: HeatReport;
  softenedBy: 'none' | 'rules' | 'gemini-flash';
  createdAt: number;
  topics: string[];
  images: PostImage[];
  remote: RemoteOrigin;
  /** Hot, carried uncooled because 暴力模式 asked for it. */
  raw: boolean;
}

export type RemotePreparation =
  | { ok: true; post: PreparedRemotePost }
  | { ok: false; reason: IngestSkipReason };

/**
 * xrend's author id for a remote account.
 *
 * Namespaced so it can never collide with a local `u_<uuid>`, and stable per
 * remote handle so author rotation treats one remote poster as one person —
 * whichever of the server or the device fetched them.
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
 * Decide whether a remote note comes in, and in what words.
 *
 * `allowRaw` — 暴力模式 is on for the reader, so a hot post comes in instead of
 * being refused. It is carried *uncooled*, not cooled-and-relabelled: `text`
 * stays the words the author wrote, `softenedBy` is `'none'`, and `heat` is the
 * real reading. Rewriting it and calling it softened would be the version of
 * this that lies.
 */
export function prepareRemoteNote(
  note: RemoteNote,
  category: PostCategory,
  { allowRaw = false, now = Date.now() }: { allowRaw?: boolean; now?: number } = {}
): RemotePreparation {
  const text = note.text.trim();
  if (!text) return { ok: false, reason: 'empty' };

  // Never later than now. Post ids and every freshness sort key on this, so a
  // remote server that stamps its posts next year would otherwise pin them to
  // the top of every feed until next year.
  const createdAt = Number.isFinite(note.createdAt) ? Math.min(note.createdAt, now) : now;
  const remote: RemoteOrigin = {
    objectId: note.objectId,
    handle: note.handle,
    host: note.host,
    url: note.url,
    ...(note.displayName ? { displayName: note.displayName } : {}),
  };
  const body = truncate(text);
  const topics = checkTopics(note.topics).topics;

  // Checked before softening: the question is whether the *original* is a fight,
  // not whether we could rephrase it into something that looks calm.
  const heat = analyzeHeat(text);
  if (heat.level === 'hot') {
    if (!allowRaw) return { ok: false, reason: 'too_hot' };
    return {
      ok: true,
      post: {
        text: body,
        originalText: text,
        category,
        // The genuine reading of the genuine text. The card damps it visually
        // on the strength of this, which only works if it is not softened.
        heat: analyzeHeat(body),
        softenedBy: 'none',
        createdAt,
        topics,
        images: note.images,
        remote,
        raw: true,
      },
    };
  }

  const result = soften(body);
  const changed = result.changes.length > 0;

  return {
    ok: true,
    post: {
      text: result.text,
      // Always kept for a remote post, whether or not the cooler fired — this is
      // somebody else's writing and the real version has to stay reachable.
      originalText: text,
      category,
      heat: result.residualHeat,
      softenedBy: changed ? result.engine : 'none',
      createdAt,
      topics,
      // Carried across whether or not the cooler fired. The rewrite is of the
      // author's sentence; their photograph is untouched either way.
      images: note.images,
      remote,
      raw: false,
    },
  };
}
