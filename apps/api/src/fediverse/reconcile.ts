// Keeping an imported post true to its upstream after it arrived.
//
// Ingest used to be append-only: a poll added what was new and never looked
// back. So an author who deleted a post, made it followers-only, put a content
// warning on it, or edited it into something xrend would never have carried
// kept being quoted here indefinitely — the same lie as a deleted account whose
// posts are still up, told about somebody who is not even an xrend user.
//
// Two ways the news arrives, and both end up here:
//
//   push  a signed `Delete` or `Update` from the author's server, when it knows
//         to send us one. It mostly does not — xrend polls, it does not follow,
//         so nobody's server has us on a delivery list.
//   poll  every successful read of a source. A read cannot say what happened to
//         a post that is not on it, but it *can* vouch for the span it covers:
//         see `window.ts` in @repo/core. A post we imported from this source,
//         stamped inside that span and missing from it, is gone upstream.
//
// Either way the question for a post that is still there is the one ingest
// asks: would `prepareRemoteNote` let it in *now*? If not, it goes. If so, and
// the words it would store differ from the words we did store, they are
// replaced.

import {
  isWithdrawn,
  prepareRemoteNote,
  type CoveredWindow,
  type RemoteNote,
  type SourceRef,
} from '@repo/core';
import { forgetIngested } from '../storage/fediverse';
import {
  deletePost,
  dissociatePostSource,
  listSourcePostsInWindow,
  replaceRemoteContent,
  type StoredPost,
} from '../storage/posts';
import type { Store } from '../storage/store';

/**
 * Stop carrying an imported post: the index and its tombstone, the body, then
 * both dedupe markers — so if the author restores it, the next poll imports it
 * again instead of finding a marker for a post that no longer exists.
 */
export async function withdrawImported(store: Store, post: StoredPost, now: number): Promise<void> {
  await deletePost(store, post, now);
  if (post.remote) await forgetIngested(store.bucket, post.remote.objectId, post.remote.url);
}

export type UpstreamOutcome = 'kept' | 'updated' | 'withdrawn';

/** The content fields a re-import can change. Identity and moderation are not among them. */
function contentOf(post: {
  text: string;
  originalText: string | null;
  heat: unknown;
  softenedBy: string;
  topics: string[];
  images?: unknown[];
  raw?: boolean;
}): string {
  return JSON.stringify([
    post.text,
    post.originalText,
    post.heat,
    post.softenedBy,
    post.topics,
    post.images ?? [],
    post.raw === true,
  ]);
}

/**
 * Re-run the import policy on a post's current upstream form.
 *
 * The stored category and timestamp are kept: the category was declared by a
 * person for the source (never inferred, so nothing here can re-infer it), and
 * the timestamp is baked into the post id and every cursor that has passed it.
 *
 * `allowRaw` is the rule ingest uses — some account has 暴力模式 on. A post
 * carried raw while that was true, and still hot when nobody has it on any
 * more, goes: the archive does not keep uncooled content just in case.
 */
export async function applyUpstream(
  store: Store,
  stored: StoredPost,
  note: RemoteNote,
  { allowRaw, now }: { allowRaw: boolean; now: number }
): Promise<UpstreamOutcome> {
  const prepared = prepareRemoteNote({ ...note, createdAt: stored.createdAt }, stored.category, {
    allowRaw,
    now,
  });
  if (!prepared.ok) {
    await withdrawImported(store, stored, now);
    return 'withdrawn';
  }

  const { raw, ...fresh } = prepared.post;
  const next: StoredPost = {
    ...stored,
    text: fresh.text,
    originalText: fresh.originalText,
    heat: fresh.heat,
    softenedBy: fresh.softenedBy,
    topics: fresh.topics,
    images: fresh.images,
    // The canonical link and handle stay what they were — a poll that matched
    // on the URL must not re-point the post at the other id — but a display
    // name the author changed is theirs to change.
    remote: stored.remote
      ? {
          ...stored.remote,
          ...(fresh.remote.displayName ? { displayName: fresh.remote.displayName } : {}),
        }
      : fresh.remote,
    raw,
  };
  if (contentOf(next) === contentOf(stored)) return 'kept';

  await replaceRemoteContent(store, next, now);
  return 'updated';
}

export interface ReconcileSummary {
  withdrawn: number;
  updated: number;
  /** Dropped from this source only — still carried because another source has it. */
  dissociated: number;
}

/**
 * Bring what one source imported back in line with a fresh read of it.
 *
 * Bounded by construction: one D1 statement for the read's window (see
 * `listSourcePostsInWindow`), then work only for posts in it. A post outside
 * the window is never touched — falling off the first page is the page moving,
 * not the post going away.
 *
 * Absent from the read means different things for the two kinds of source:
 *
 *   actor  the author's own outbox no longer lists it publicly. That is a
 *          delete, a visibility change or a content warning, and every one of
 *          them means stop carrying it, whichever source it also came through.
 *   tag    the post may still be up with the tag edited away. So only this
 *          source lets go of it, and the post goes only when no other source
 *          that is still polled carries it. A source nobody polls any more
 *          never gets a chance to reconcile, so its association does not count.
 */
export async function reconcileSource(
  store: Store,
  {
    ref,
    sourceId,
    window,
    notes,
    operatorSourceIds,
    allowRaw,
    now,
  }: {
    ref: SourceRef;
    sourceId: string;
    window: CoveredWindow | null;
    notes: readonly RemoteNote[];
    operatorSourceIds: readonly string[];
    allowRaw: boolean;
    now: number;
  }
): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = { withdrawn: 0, updated: 0, dissociated: 0 };
  if (!window) return summary;

  const imported = await listSourcePostsInWindow(store, sourceId, window, operatorSourceIds);
  if (imported.length === 0) return summary;

  const byObject = new Map(notes.map((note) => [note.objectId, note]));
  // Matched on the URL too: Matters publishes an `Article` and a companion
  // `Note` with different ids and one `url`, the reader keeps the Article, and
  // the copy we hold may be the companion that came in through a tag.
  const byUrl = new Map(notes.map((note) => [note.url, note]));
  const present = new Set(byObject.keys());

  for (const { post, otherPolledSources } of imported) {
    const remote = post.remote;
    if (!remote) continue;
    const note = byObject.get(remote.objectId) ?? (remote.url ? byUrl.get(remote.url) : undefined);

    if (note) {
      const outcome = await applyUpstream(store, post, note, { allowRaw, now });
      if (outcome === 'withdrawn') summary.withdrawn += 1;
      if (outcome === 'updated') summary.updated += 1;
      continue;
    }

    // The listing is already restricted to the window; this is the core rule
    // applied to the same facts, so the two can never disagree about a post
    // on the edge.
    if (!isWithdrawn({ objectId: remote.objectId, createdAt: post.createdAt }, window, present)) {
      continue;
    }

    if (ref.kind === 'tag' && otherPolledSources > 0) {
      await dissociatePostSource(store, post.id, sourceId);
      summary.dissociated += 1;
    } else {
      await withdrawImported(store, post, now);
      summary.withdrawn += 1;
    }
  }

  return summary;
}
