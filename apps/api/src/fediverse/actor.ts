// The JSON-LD documents xrend serves to other ActivityPub servers.
//
// A Mastodon or Threads user who follows `@u8d9b9551@xrend.example` fetches the
// Person here, then receives `Create(Note)` activities built by `noteActivity`.
//
// One thing worth being explicit about: the Note carries `post.text`, which is
// the *cooled* text, because that is what xrend published. `post.originalText` is
// not federated — the author asked xrend to publish the cooled version, and
// shipping the pre-cooling draft to other servers would undo that choice.

import type { StoredPost } from '../storage/posts';
import { AS_CONTEXT, actorId, noteId, preferredUsername, type FediverseConfig } from './config';
import { keyIdFor } from './keys';

const PUBLIC_AUDIENCE = 'https://www.w3.org/ns/activitystreams#Public';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Plain text → the minimal HTML fediverse servers expect in `content`. */
function toContentHtml(text: string): string {
  return escapeHtml(text)
    .split('\n\n')
    .map((paragraph) => `<p>${paragraph.split('\n').join('<br />')}</p>`)
    .join('');
}

export interface ActorInput {
  userId: string;
  /** The Chinese handle. Becomes the display name; the wire name is ASCII. */
  displayName: string;
  publicKeyPem: string;
  summary: string;
}

export function personActor(config: FediverseConfig, input: ActorInput): Record<string, unknown> {
  const id = actorId(config, input.userId);
  return {
    '@context': AS_CONTEXT,
    id,
    type: 'Person',
    preferredUsername: preferredUsername(input.userId),
    name: input.displayName,
    summary: input.summary,
    url: id,
    inbox: `${id}/inbox`,
    outbox: `${id}/outbox`,
    followers: `${id}/followers`,
    endpoints: { sharedInbox: `${config.origin}/ap/inbox` },
    manuallyApprovesFollowers: false,
    discoverable: true,
    published: new Date(0).toISOString(),
    publicKey: {
      id: keyIdFor(config.origin, input.userId),
      owner: id,
      publicKeyPem: input.publicKeyPem,
    },
  };
}

export function noteObject(
  config: FediverseConfig,
  post: StoredPost
): Record<string, unknown> {
  const author = actorId(config, post.authorId);
  return {
    id: noteId(config, post.id),
    type: 'Note',
    attributedTo: author,
    content: toContentHtml(post.text),
    contentMap: { 'zh-Hant': toContentHtml(post.text) },
    published: new Date(post.createdAt).toISOString(),
    url: noteId(config, post.id),
    to: [PUBLIC_AUDIENCE],
    cc: [`${author}/followers`],
    // xrend topics are ActivityPub hashtags, unchanged.
    tag: post.topics.map((topic) => ({
      type: 'Hashtag',
      href: `${config.origin}/topics/${encodeURIComponent(topic)}`,
      name: `#${topic}`,
    })),
  };
}

export function noteActivity(
  config: FediverseConfig,
  post: StoredPost
): Record<string, unknown> {
  const author = actorId(config, post.authorId);
  return {
    '@context': AS_CONTEXT,
    id: `${noteId(config, post.id)}/activity`,
    type: 'Create',
    actor: author,
    published: new Date(post.createdAt).toISOString(),
    to: [PUBLIC_AUDIENCE],
    cc: [`${author}/followers`],
    object: noteObject(config, post),
  };
}

/** The `Accept` that turns an inbound `Follow` into an actual follower. */
export function acceptActivity(
  config: FediverseConfig,
  userId: string,
  follow: Record<string, unknown>
): Record<string, unknown> {
  const id = actorId(config, userId);
  return {
    '@context': AS_CONTEXT,
    id: `${id}#accepts/${Date.now()}`,
    type: 'Accept',
    actor: id,
    object: follow,
  };
}

export function deleteActivity(
  config: FediverseConfig,
  post: StoredPost
): Record<string, unknown> {
  const author = actorId(config, post.authorId);
  return {
    '@context': AS_CONTEXT,
    id: `${noteId(config, post.id)}#delete`,
    type: 'Delete',
    actor: author,
    to: [PUBLIC_AUDIENCE],
    object: { id: noteId(config, post.id), type: 'Tombstone' },
  };
}

/**
 * `Delete` of the actor itself, sent when an account is deleted.
 *
 * Without this every server that ever followed the account keeps a live-looking
 * Person for it forever. Mastodon treats a self-`Delete` as a tombstone and
 * removes the account and its posts.
 */
export function deleteActorActivity(
  config: FediverseConfig,
  userId: string
): Record<string, unknown> {
  const id = actorId(config, userId);
  return {
    '@context': AS_CONTEXT,
    id: `${id}#delete`,
    type: 'Delete',
    actor: id,
    to: [PUBLIC_AUDIENCE],
    object: id,
  };
}

export { PUBLIC_AUDIENCE };
