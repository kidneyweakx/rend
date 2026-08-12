import type { Post } from '@repo/core';
import type { StoredPost } from './storage/posts';
import type { PostReactions } from './storage/reactions';
import { emptyPostReactions } from './storage/reactions';
import { authorOf } from './storage/users';

/** R2 shape → the shape `PostSchema` describes. The app parses it back. */
export function toWirePost(stored: StoredPost, reactions?: PostReactions): Post {
  const { counts, viewer } = reactions ?? emptyPostReactions();
  return {
    id: stored.id,
    // A federated post keeps its real author handle — we do not relabel someone
    // else's writing with a xrend nickname.
    author: stored.remote
      ? { id: stored.authorId, handle: stored.remote.handle }
      : authorOf(stored.authorId),
    text: stored.text,
    originalText: stored.originalText,
    category: stored.category,
    heat: stored.heat,
    softenedBy: stored.softenedBy,
    createdAt: stored.createdAt,
    reactions: counts,
    viewerReaction: viewer,
    topics: stored.topics ?? [],
    remote: stored.remote ?? null,
    // Hotlinks to the origin instance, never anything xrend hosts. Empty for
    // every locally written post, and for a row stored before the ingest read
    // attachments — see `toPost`.
    images: stored.images ?? [],
    // The card needs to know so it can say so. A post that skipped the cooler
    // and renders like one that went through it is the lie rule 8 is about.
    raw: stored.raw === true,
    hidden: stored.hiddenAt != null,
  };
}
