// Giving an imported fediverse post a row.
//
// Whether a remote note comes in at all, and in what words, is decided in
// `@repo/core` (`prepareRemoteNote`) — the phone runs the same decision when it
// fetches its own subscriptions, and two copies of that policy would be two
// chances for "the server would never have carried this" to stop being true.
// What is left here is the part only the server has: a post id and an author id
// in *its* namespace.

import {
  prepareRemoteNote,
  remoteAuthorId,
  type IngestSkipReason,
  type PostCategory,
  type RemoteNote,
} from '@repo/core';
import type { StoredPost } from '../storage/posts';
import { createPostId } from '../storage/posts';

export { remoteAuthorId };
export type { IngestSkipReason, RemoteNote };

export type IngestResult =
  | { ok: true; post: StoredPost }
  | { ok: false; reason: IngestSkipReason };

/**
 * `allowRaw` — 暴力模式 is on for somebody, so a hot post comes in uncooled and
 * marked `raw`; every read path filters those out unless the account asking has
 * the mode on. See `prepareRemoteNote` for why it is never cooled-and-relabelled.
 */
export function ingestNote(
  note: RemoteNote,
  category: PostCategory,
  options: { allowRaw?: boolean } = {}
): IngestResult {
  const prepared = prepareRemoteNote(note, category, options);
  if (!prepared.ok) return prepared;

  const { raw, ...post } = prepared.post;
  return {
    ok: true,
    post: {
      id: createPostId(post.createdAt),
      authorId: remoteAuthorId(note.handle),
      ...post,
      ...(raw ? { raw: true } : {}),
    },
  };
}
