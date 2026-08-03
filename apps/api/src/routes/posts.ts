import {
  CreatePostInputSchema,
  ReactInputSchema,
  analyzeHeat,
  checkTopics,
  extractTopics,
  hasFightSignal,
  isNightSnackTime,
} from '@repo/core';
import { Hono } from 'hono';
import { softenerFor } from '../ai/softener';
import type { AppBindings } from '../env';
import { deleteActivity, noteActivity } from '../fediverse/actor';
import { fediverseConfig } from '../fediverse/config';
import { deliverToFollowers } from '../fediverse/deliver';
import { badRequest, forbidden, nightSnackOnly, notFound, tooHot } from '../http';
import { limitPostWrites, limitReactions } from '../middleware/rate-limit';
import { requireActiveAccount, requireSession } from '../session';
import { isPostId } from '../storage/keys';
import { createPostId, deletePost, getPost, putPost } from '../storage/posts';
import type { StoredPost } from '../storage/posts';
import { deleteReactionsFor, readReactions, setReaction } from '../storage/reactions';
import { linkTopics, unlinkTopics } from '../storage/topics';
import { validate } from './validate';
import { toWirePost } from '../wire';

export const postRoutes = new Hono<AppBindings>();

postRoutes.use('*', requireSession);

// A path guard protects the optional report handler whenever it is registered,
// without inventing a placeholder route when that feature is absent.

// Mutations additionally confirm the account still exists. A session token is a
// stateless HMAC, so it outlives the account it names — without this, someone
// who kept their token could keep posting after asking to be deleted. Reads skip
// the check: a deleted account has nothing left to read.

/**
 * `POST /v1/posts`
 *
 * The draft is cooled here, not on the device. The app previews the same result
 * by calling the same `soften()` locally, but the stored text is whatever the
 * server computed — a patched client cannot publish an uncooled post.
 */
postRoutes.post('/', limitPostWrites, requireActiveAccount, validate('json', CreatePostInputSchema), async (c) => {
  const input = c.req.valid('json');
  const now = new Date();

  if (isNightSnackTime(now)) {
    if (input.category !== 'food_treaty') {
      throw nightSnackOnly('現在是宵夜時間，只收食物的貼文。認真的話題明天再說。');
    }
    // The category is a claim the client makes about its own post, so it cannot
    // be the whole check: `{"text":"塔綠班","category":"food_treaty"}` is warm,
    // not hot, and would otherwise land in the food-only feed. Look at what the
    // post actually says — before softening, since softening rewrites the very
    // words being looked for.
    if (hasFightSignal(analyzeHeat(input.text))) {
      throw nightSnackOnly('宵夜時間不聊這種的。明天早上再說。');
    }
  }

  const result = await softenerFor(c.env).soften(input.text);

  // 「算了啦」: a draft this hot has no publish path at all.
  if (result.heat.level === 'hot') {
    throw tooHot('這篇太容易吵起來了，按「算了啦」吧。');
  }

  // Tags are validated again here — the composer already did it, but a tag is a
  // permanent label and the client is not the authority on what is calm.
  // Anything the author only wrote inline as `#tag` counts too.
  const requested = [...input.topics, ...extractTopics(input.text)];
  const { topics } = checkTopics(requested);

  const createdAt = now.getTime();
  const changed = result.changes.length > 0;
  const post: StoredPost = {
    id: createPostId(createdAt),
    authorId: c.var.userId,
    text: result.text,
    originalText: changed && input.keepOriginal ? result.original : null,
    heat: result.residualHeat,
    softenedBy: changed ? result.engine : 'none',
    category: input.category,
    createdAt,
    topics,
    remote: null,
  };

  await putPost(c.env.REND_BUCKET, post);
  await linkTopics(c.env.REND_BUCKET, post.id, topics, {
    heat: post.heat.score,
    category: post.category,
    createdAt,
  });

  // Federate after responding. A Mastodon inbox that takes four seconds must not
  // make posting take four seconds.
  const config = fediverseConfig(c.env);
  if (config) {
    c.executionCtx.waitUntil(
      deliverToFollowers(c.env.REND_BUCKET, config, post.authorId, noteActivity(config, post))
    );
  }

  return c.json(toWirePost(post), 201);
});

postRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(c.env.REND_BUCKET, id);
  if (!post) throw notFound('這篇貼文已經飄走了。');

  const reactions = await readReactions(c.env.REND_BUCKET, id, c.var.userId);
  return c.json(toWirePost(post, reactions));
});

postRoutes.delete('/:id', requireActiveAccount, async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(c.env.REND_BUCKET, id);
  if (!post) throw notFound('這篇貼文已經飄走了。');
  if (post.authorId !== c.var.userId) throw forbidden('只能刪自己的貼文。');

  // Satellite records first, body last. If cleanup fails halfway the post is
  // still there, so retrying the delete finds it and picks up where it stopped —
  // deleting the body first would 404 the retry and orphan the leftovers.
  await deleteReactionsFor(c.env.REND_BUCKET, id);
  await unlinkTopics(c.env.REND_BUCKET, id, post.topics);
  await deletePost(c.env.REND_BUCKET, id);

  // Tell the servers that received it. A delete that only happens locally leaves
  // the post live on every instance that copied it.
  const config = fediverseConfig(c.env);
  if (config && !post.remote) {
    c.executionCtx.waitUntil(
      deliverToFollowers(c.env.REND_BUCKET, config, post.authorId, deleteActivity(config, post))
    );
  }

  return c.body(null, 204);
});

/**
 * `PUT /v1/posts/:id/reaction` — 🧋 / 🫠 / ☁️, or `null` to take it back.
 * Idempotent: one object per (post, user), so double-tapping cannot double-count.
 */
postRoutes.put('/:id/reaction', limitReactions, requireActiveAccount, validate('json', ReactInputSchema), async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(c.env.REND_BUCKET, id);
  if (!post) throw notFound('這篇貼文已經飄走了。');

  await setReaction(c.env.REND_BUCKET, id, c.var.userId, c.req.valid('json').kind);
  const reactions = await readReactions(c.env.REND_BUCKET, id, c.var.userId);
  return c.json(toWirePost(post, reactions));
});
