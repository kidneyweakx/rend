import { storeFor } from '../storage/store';
import {
  CreatePostInputSchema,
  ReactInputSchema,
  analyzeHeat,
  checkTopics,
  extractTopics,
  hasFightSignal,
  isHost,
  isNightSnackTime,
  normalizeHost,
} from '@repo/core';
import type { AuthoredPostsResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import { verifySoftenToken } from '../ai/soften-token';
import { acceptModelRewrite, rulesSoftener } from '../ai/softener';
import type { AppBindings } from '../env';
import { deleteActivity, noteActivity } from '../fediverse/actor';
import { fediverseConfig } from '../fediverse/config';
import { deliverToFollowers } from '../fediverse/deliver';
import { badRequest, forbidden, nightSnackOnly, notFound, tooHot } from '../http';
import { postStatus } from '../links/mastodon';
import { getLink } from '../storage/links';
import { limitPostWrites, limitReactions } from '../middleware/rate-limit';
import { requireSession } from '../session';
import { isPostId } from '../storage/keys';
import {
  createPostId,
  deletePost,
  getPost,
  getPostsForViewer,
  listAuthorPosts,
  putPost,
} from '../storage/posts';
import type { StoredPost } from '../storage/posts';
import { readReactions, setReaction } from '../storage/reactions';
import { validate } from './validate';
import { toWirePost } from '../wire';

export const postRoutes = new Hono<AppBindings>();

/**
 * Publish the softened text to the author's linked accounts.
 *
 * Runs after the response, so a slow instance cannot make posting feel slow,
 * and one host failing does not stop the others. Failures are logged rather
 * than surfaced: the xrend post exists either way, and there is no honest way
 * to report a cross-post outcome in a response that has already been sent —
 * the linked-accounts screen is where a broken link becomes visible.
 *
 * A host the author has not linked is skipped in silence. It is not an error
 * worth a log line; it is a stale client sending a host that was unlinked.
 */
async function crossPost(
  env: AppBindings['Bindings'],
  userId: string,
  post: StoredPost,
  hosts: readonly string[]
): Promise<void> {
  for (const raw of hosts) {
    const host = normalizeHost(raw);
    if (!isHost(host)) continue;

    const link = await getLink(storeFor(env), userId, host);
    if (!link) continue;

    // The xrend post id as the idempotency key: a retry of the same post is the
    // same status over there, not a second copy.
    const sent = await postStatus(host, link.accessToken, post.text, post.id);
    if (!sent.ok) {
      console.error(`cross-post to ${host} failed: ${sent.reason}`);
    }
  }
}

postRoutes.use('*', requireSession);

// `requireSession` already proves the account exists and that the token has not
// been signed out, so nothing here needs a second gate — see `src/session.ts`.

/**
 * `POST /v1/posts`
 *
 * The draft is cooled here, not on the device. The app previews the same result
 * by calling the same `soften()` locally, but the stored text is whatever the
 * server computed — a patched client cannot publish an uncooled post.
 *
 * With a `softenToken` from `POST /v1/soften`, the stored text is the AI rewrite
 * that token vouches for — adopted as-is, with no second model call. Without
 * one, or with one that does not verify for this account and this exact draft,
 * it is the rules engine. The model is never called from here: AI softening is
 * a button the author pressed, not something publishing does on its own.
 */
postRoutes.post('/', limitPostWrites, validate('json', CreatePostInputSchema), async (c) => {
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

  const baseline = await rulesSoftener.soften(input.text);

  // 「算了啦」: a draft this hot has no publish path at all.
  //
  // Checked on the *original* text's heat, before any token is even looked at.
  // A subscriber's AI rewrite of a hot draft may well read calm — it does not
  // matter. What is paid for is the quality of a rewrite, never passage through
  // this gate (spec §3.7, invariant B3).
  if (baseline.heat.level === 'hot') {
    throw tooHot('這篇太容易吵起來了，按「算了啦」吧。');
  }

  // A token that does not verify is not an error: the post is cooled by the
  // rules, and `softenedBy` says `rules`. Refusing would lose the draft over an
  // expired 15-minute window; pretending would be rule 8.
  const adopted = input.softenToken
    ? await verifySoftenToken(
        c.env.SESSION_SECRET,
        c.var.userId,
        input.text,
        input.softenToken,
        now.getTime()
      )
    : null;
  const result = (adopted !== null && acceptModelRewrite(baseline, adopted)) || baseline;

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

  await putPost(storeFor(c.env), post);

  // Federate after responding. A Mastodon inbox that takes four seconds must not
  // make posting take four seconds.
  const config = fediverseConfig(c.env);
  if (config) {
    c.executionCtx.waitUntil(
      deliverToFollowers(storeFor(c.env), config, post.authorId, noteActivity(config, post))
    );
  }

  // Cross-post to linked accounts, also after responding and for the same
  // reason. What goes out is `post.text` — the softened version, the same
  // string that federates from here. Sending the draft instead would be
  // overruling the choice the author made by publishing on xrend at all.
  if (input.crossPostTo.length > 0) {
    c.executionCtx.waitUntil(crossPost(c.env, c.var.userId, post, input.crossPostTo));
  }

  return c.json(toWirePost(post), 201);
});

/** Query strings are strings; this is where they stop being strings. */
const MinePageWireSchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(
    v.pipe(v.string(), v.transform(Number), v.number(), v.integer(), v.minValue(1), v.maxValue(50))
  ),
});

/**
 * `GET /v1/posts/mine?cursor=&limit=`
 *
 * Everything the caller has written, newest first. Registered before `/:id`
 * because Hono matches in order — though `isPostId('mine')` is false, so the
 * wrong order would 400 rather than do something surprising.
 *
 * No ranking and no feed mode: this is a record of what you wrote, so it must
 * not be filtered by the same rules that decide what is worth showing a
 * stranger at 3am. Posts pulled from the feed by reports are here too — this is
 * where their author can still read and delete them.
 */
postRoutes.get('/mine', validate('query', MinePageWireSchema), async (c) => {
  const { cursor, limit = 20 } = c.req.valid('query');
  const store = storeFor(c.env);

  const window = await listAuthorPosts(store, c.var.userId, limit, cursor);
  // A row whose body is gone resolves to nothing and is dropped rather than
  // rendered blank. That is the only inconsistency this layout allows, and it
  // is the harmless one.
  const page = await getPostsForViewer(store, window.postIds, c.var.userId);

  const body: AuthoredPostsResponse = {
    posts: page.map(({ post, reactions }) => toWirePost(post, reactions)),
    nextCursor: window.nextCursor,
    generatedAt: Date.now(),
  };
  return c.json(body);
});

/**
 * `GET /v1/posts/:id`
 *
 * A detail read goes through the same public-view check as every list: hidden,
 * raw (unless this account turned 暴力模式 on) and blocked authors are a 404.
 * Reading by id used to skip it, which made the id the one way around all
 * three — a raw post was a link away from an account that never opted in.
 *
 * The author is the exception, for their own hidden post only: 「我的貼文」 is
 * where they reach it, and a detail tap from there must not say it vanished.
 */
postRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');
  const store = storeFor(c.env);

  const [visible] = await getPostsForViewer(store, [id], c.var.userId, {
    publicView: true,
    includeRaw: c.var.violentMode,
  });
  if (visible) return c.json(toWirePost(visible.post, visible.reactions));

  const own = await getPost(store, id);
  if (!own || own.authorId !== c.var.userId) throw notFound('這篇貼文已經飄走了。');

  const reactions = await readReactions(store, id, c.var.userId);
  return c.json(toWirePost(own, reactions));
});

postRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(storeFor(c.env), id);
  if (!post) throw notFound('這篇貼文已經飄走了。');
  if (post.authorId !== c.var.userId) throw forbidden('只能刪自己的貼文。');

  // The row goes first and its reactions, reports and topic links cascade in
  // the same D1 transaction. `deletePost` removes the R2 body second, so an
  // interrupted delete can only leave an invisible archive orphan.
  await deletePost(storeFor(c.env), post);

  // Tell the servers that received it. A delete that only happens locally leaves
  // the post live on every instance that copied it.
  const config = fediverseConfig(c.env);
  if (config && !post.remote) {
    c.executionCtx.waitUntil(
      deliverToFollowers(storeFor(c.env), config, post.authorId, deleteActivity(config, post))
    );
  }

  return c.body(null, 204);
});

/**
 * `PUT /v1/posts/:id/reaction` — 🧋 / 🫠 / ☁️, or `null` to take it back.
 * Idempotent: one object per (post, user), so double-tapping cannot double-count.
 */
postRoutes.put('/:id/reaction', limitReactions, validate('json', ReactInputSchema), async (c) => {
  const id = c.req.param('id');
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(storeFor(c.env), id);
  if (!post) throw notFound('這篇貼文已經飄走了。');

  await setReaction(storeFor(c.env), id, c.var.userId, c.req.valid('json').kind);
  const reactions = await readReactions(storeFor(c.env), id, c.var.userId);
  return c.json(toWirePost(post, reactions));
});
