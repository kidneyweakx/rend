// What a signed `Delete` or `Update` from another server is allowed to do to a
// post we imported.
//
// ## Who may retract a post
//
// A valid HTTP Signature proves which actor sent the request. It says nothing
// about whether that actor wrote the thing it wants removed — and the check that
// used to stand here compared the post's object id with the object id we had
// just looked the post up by, which is true of every post and so authorised any
// server that could sign anything to delete anything we had imported.
//
// So both of these must hold, and each closes a different hole:
//
//   origin  the object id lives on the signer's own server. A server can only
//           speak for objects it hosts; this is the ActivityPub same-origin
//           rule, and it is what stops one instance deleting another's posts.
//   author  the post's recorded handle is the signer's handle. Same server is
//           not same person: without this any account on mastodon.social could
//           delete any other mastodon.social account's post from xrend.
//
// The signer's handle is `@preferredUsername@<key host>` (see `fetchActorKey`),
// and the stored one is what the reader recorded. On an instance whose account
// domain differs from its web domain the two do not match, and the push is
// ignored — conservatively, because the poll reconciliation (`reconcile.ts`)
// still removes the post once the author's own source stops listing it.

import {
  htmlToText,
  imagesFromActivityPub,
  remoteAuthorId,
  type RemoteNote,
} from '@repo/core';
import { forgetIngestedMany } from '../storage/fediverse';
import { deleteAuthorPosts, listRemoteAuthorPosts, type StoredPost } from '../storage/posts';
import type { Store } from '../storage/store';
import type { VerifiedSender } from './signature';

const PUBLIC = new Set([
  'https://www.w3.org/ns/activitystreams#Public',
  'as:Public',
  'Public',
]);

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function isAuthoredBy(sender: VerifiedSender, post: StoredPost): boolean {
  const remote = post.remote;
  if (!remote || !sender.handle) return false;
  const objectOrigin = originOf(remote.objectId);
  if (!objectOrigin || objectOrigin !== originOf(sender.actorId)) return false;
  return sender.handle.toLowerCase() === remote.handle.toLowerCase();
}

/**
 * Remove every post we imported from an actor that deleted itself.
 *
 * Keyed on `remoteAuthorId(sender.handle)` — the author id ingest assigned from
 * the same handle — so only the signer's own posts can match. One D1 batch for
 * the rows and their tombstones (index first, as everywhere), then the bodies,
 * then the dedupe markers, all in bulk: an account can have hundreds of
 * imports and one request per post would not fit in a Worker invocation.
 *
 * In practice most servers make the actor's key unfetchable as part of
 * deleting it, so the signature on this very request often cannot be verified
 * and it never reaches here. That is the price of verifying at all; the poll
 * reconciliation catches the posts as the account's source goes dark.
 */
export async function withdrawActor(
  store: Store,
  sender: VerifiedSender,
  now: number
): Promise<number> {
  if (!sender.handle) return 0;
  const authorId = remoteAuthorId(sender.handle);
  const senderOrigin = originOf(sender.actorId);
  const posts = (await listRemoteAuthorPosts(store, authorId)).filter(
    (post) => originOf(post.objectId) === senderOrigin
  );
  if (posts.length === 0) return 0;

  await deleteAuthorPosts(
    store,
    authorId,
    posts.map((post) => post.id),
    now
  );
  await forgetIngestedMany(store.bucket, posts);
  return posts.length;
}

interface ApObject {
  id?: unknown;
  type?: unknown;
  name?: unknown;
  summary?: unknown;
  content?: unknown;
  url?: unknown;
  attributedTo?: unknown;
  to?: unknown;
  cc?: unknown;
  sensitive?: unknown;
  tag?: unknown;
  attachment?: unknown;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function typesOf(value: { type?: unknown }): string[] {
  return asArray(value.type).filter((entry): entry is string => typeof entry === 'string');
}

function firstString(value: unknown): string | null {
  for (const entry of asArray(value)) {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object') {
      const id = (entry as { id?: unknown; href?: unknown }).href ?? (entry as { id?: unknown }).id;
      if (typeof id === 'string') return id;
    }
  }
  return null;
}

export type UpdateReading =
  | { kind: 'note'; note: RemoteNote }
  /** Still the author's post, but in a form the import policy refuses outright. */
  | { kind: 'refused' }
  /** Not a Note or Article — a profile update, a poll, something we never import. */
  | { kind: 'ignored' };

/**
 * Read the object of an inbound `Update` the way the outbox reader reads a
 * `Create`: public, not sensitive, no content warning on a Note, an Article's
 * title and abstract rather than its body.
 *
 * This mirrors `noteFrom` in @repo/core's `outbox.ts`, which is not exported.
 * The format rules belong there, next to the reader, and this copy should be
 * replaced by it once core exports a single-object parser. Identity — handle,
 * host, canonical URL, timestamp — is taken from the stored post, never from
 * the update: an edit changes words, not who wrote them or where they live.
 */
export function readUpdatedObject(
  object: unknown,
  stored: StoredPost,
  sender: VerifiedSender
): UpdateReading {
  if (!object || typeof object !== 'object' || !stored.remote) return { kind: 'ignored' };
  const note = object as ApObject;
  const types = typesOf(note);
  const isArticle = types.includes('Article');
  if (!isArticle && !types.includes('Note')) return { kind: 'ignored' };

  // An update that claims to be by somebody else is not this author's edit.
  const attributed = firstString(note.attributedTo);
  if (attributed && attributed !== sender.actorId) return { kind: 'ignored' };

  const audience = [...asArray(note.to), ...asArray(note.cc)];
  if (!audience.some((entry) => typeof entry === 'string' && PUBLIC.has(entry))) {
    return { kind: 'refused' };
  }
  if (note.sensitive === true) return { kind: 'refused' };

  const summary = typeof note.summary === 'string' ? note.summary.trim() : '';
  // On a Note, `summary` is a content warning; on an Article it is the abstract.
  if (!isArticle && summary) return { kind: 'refused' };

  const content = typeof note.content === 'string' ? note.content : '';
  let text: string;
  if (isArticle) {
    const title = typeof note.name === 'string' ? note.name.trim() : '';
    const abstract = htmlToText(summary) || htmlToText(content);
    text = title && abstract ? `${title}\n\n${abstract}` : title || abstract;
  } else {
    text = htmlToText(content);
  }

  const topics = asArray(note.tag).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const tag = entry as { type?: unknown; name?: unknown };
    return typesOf(tag).includes('Hashtag') && typeof tag.name === 'string' ? [tag.name] : [];
  });

  return {
    kind: 'note',
    note: {
      objectId: stored.remote.objectId,
      url: stored.remote.url,
      handle: stored.remote.handle,
      host: stored.remote.host,
      displayName: stored.remote.displayName ?? null,
      text,
      topics,
      images: imagesFromActivityPub(note.attachment),
      createdAt: stored.createdAt,
    },
  };
}
