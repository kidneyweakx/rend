import { CreatePostInputSchema, ReactInputSchema, isNightSnackTime } from '@repo/core';
import { Hono } from 'hono';
import { softenerFor } from '../ai/softener';
import type { AppBindings } from '../env';
import { badRequest, forbidden, nightSnackOnly, notFound, tooHot } from '../http';
import { requireSession } from '../session';
import { isPostId } from '../storage/keys';
import { createPostId, deletePost, getPost, putPost } from '../storage/posts';
import type { StoredPost } from '../storage/posts';
import { deleteReactionsFor, readReactions, setReaction } from '../storage/reactions';
import { validate } from './validate';
import { toWirePost } from '../wire';

export const postRoutes = new Hono<AppBindings>();

postRoutes.use('*', requireSession);

/**
 * `POST /v1/posts`
 *
 * The draft is cooled here, not on the device. The app previews the same result
 * by calling the same `soften()` locally, but the stored text is whatever the
 * server computed — a patched client cannot publish an uncooled post.
 */
postRoutes.post('/', validate('json', CreatePostInputSchema), async (c) => {
  const input = c.req.valid('json');
  const now = new Date();

  if (isNightSnackTime(now) && input.category !== 'food_treaty') {
    throw nightSnackOnly('現在是宵夜時間，只收食物的貼文。認真的話題明天再說。');
  }

  const result = await softenerFor(c.env).soften(input.text);

  // 「算了啦」: a draft this hot has no publish path at all.
  if (result.heat.level === 'hot') {
    throw tooHot('這篇太容易吵起來了，按「算了啦」吧。');
  }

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
  };

  await putPost(c.env.REND_BUCKET, post);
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

postRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(c.env.REND_BUCKET, id);
  if (!post) throw notFound('這篇貼文已經飄走了。');
  if (post.authorId !== c.var.userId) throw forbidden('只能刪自己的貼文。');

  await deletePost(c.env.REND_BUCKET, id);
  await deleteReactionsFor(c.env.REND_BUCKET, id);
  return c.body(null, 204);
});

/**
 * `PUT /v1/posts/:id/reaction` — 🧋 / 🫠 / ☁️, or `null` to take it back.
 * Idempotent: one object per (post, user), so double-tapping cannot double-count.
 */
postRoutes.put('/:id/reaction', validate('json', ReactInputSchema), async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(c.env.REND_BUCKET, id);
  if (!post) throw notFound('這篇貼文已經飄走了。');

  await setReaction(c.env.REND_BUCKET, id, c.var.userId, c.req.valid('json').kind);
  const reactions = await readReactions(c.env.REND_BUCKET, id, c.var.userId);
  return c.json(toWirePost(post, reactions));
});
