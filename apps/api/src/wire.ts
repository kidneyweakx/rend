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
    author: authorOf(stored.authorId),
    text: stored.text,
    originalText: stored.originalText,
    category: stored.category,
    heat: stored.heat,
    softenedBy: stored.softenedBy,
    createdAt: stored.createdAt,
    reactions: counts,
    viewerReaction: viewer,
  };
}
