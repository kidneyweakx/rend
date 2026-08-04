// The review queue behind automatic hiding.
//
// `POST /v1/moderation/reports` pulls a post out of circulation once
// AUTO_HIDE_REPORT_THRESHOLD distinct people report it, and the comment there
// says hiding first and deciding later is what makes a timely response
// promisable by one person. This file is the "deciding later" half. Without it
// the threshold is a one-way door: three accounts can bury anything —
// including a post pulled in from another server — and nobody can undo it.
//
// Not a user-facing surface. Authentication is a single bearer secret rather
// than an account with an operator flag, because a flag lives behind a session
// token, and a session token is one lost phone away from being someone else's.
// Absent `OPERATOR_TOKEN` ⇒ every route here 404s, the same all-or-nothing gate
// federation and passkeys use.

import { storeFor } from '../storage/store';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { deleteActivity } from '../fediverse/actor';
import { fediverseConfig } from '../fediverse/config';
import { deliverToFollowers } from '../fediverse/deliver';
import { badRequest, notFound, unauthorized } from '../http';
import { isPostId } from '../storage/keys';
import { listReportsFor, deleteReportsFor, type ReportDetail } from '../storage/moderation';
import {
  deletePost,
  getPost,
  getPosts,
  listHiddenPosts,
  restorePost,
  type StoredPost,
} from '../storage/posts';
import { validate } from './validate';

export const operatorRoutes = new Hono<AppBindings>();

const encoder = new TextEncoder();

/**
 * Compare without leaking where the first difference is.
 *
 * Runs over the longer of the two so a short guess does not return faster than
 * a nearly-right one.
 */
function constantTimeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

const requireOperator = createMiddleware<AppBindings>(async (c, next) => {
  const expected = c.env.OPERATOR_TOKEN?.trim();
  // 404 rather than 401: an unconfigured instance should not advertise that
  // these routes exist and are merely locked.
  if (!expected) throw notFound('No route here.');

  const header = c.req.header('authorization') ?? '';
  const [scheme, ...rest] = header.split(' ');
  const presented = scheme?.toLowerCase() === 'bearer' ? rest.join(' ').trim() : '';
  if (!presented || !constantTimeEqual(presented, expected)) {
    throw unauthorized('Not the operator.');
  }

  await next();
});

operatorRoutes.use('*', requireOperator);

/**
 * These shapes are deliberately not in `@repo/core`.
 *
 * That package is the contract between the app and the API, and both sides parse
 * against it. Nothing in the app calls these routes — the operator does, with
 * curl — so putting them there would imply a client that does not exist.
 */
interface HiddenPostEntry {
  id: string;
  authorId: string;
  /** The stored (already cooled) text, so the operator judges what readers saw. */
  text: string;
  /** What the author actually typed, when it was kept. Sometimes the real answer. */
  originalText: string | null;
  createdAt: number;
  hiddenAt: number | null;
  /** The canonical post on its home server, when this came in over ActivityPub. */
  remoteUrl: string | null;
  reports: ReportDetail[];
}

interface HiddenQueueResponse {
  posts: HiddenPostEntry[];
  nextCursor: string | null;
  /** True when the scan hit its budget — there may be more, unseen. */
  truncated: boolean;
  generatedAt: number;
}

const HiddenQueryWireSchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(
    v.pipe(v.string(), v.transform(Number), v.number(), v.integer(), v.minValue(1), v.maxValue(50))
  ),
});

function toEntry(post: StoredPost, reports: ReportDetail[]): HiddenPostEntry {
  return {
    id: post.id,
    authorId: post.authorId,
    text: post.text,
    originalText: post.originalText,
    createdAt: post.createdAt,
    hiddenAt: post.hiddenAt ?? null,
    remoteUrl: post.remote?.url ?? null,
    reports,
  };
}

/**
 * `GET /v1/operator/hidden?cursor=&limit=`
 *
 * Everything currently pulled from circulation, with the reasons given. Reporter
 * identities are not included — see `listReportsFor`.
 */
operatorRoutes.get('/hidden', validate('query', HiddenQueryWireSchema), async (c) => {
  const { cursor, limit = 20 } = c.req.valid('query');
  const store = storeFor(c.env);

  const window = await listHiddenPosts(store, limit, cursor);
  const posts = await getPosts(store, window.postIds.slice(0, limit));
  const reports = await Promise.all(posts.map((post) => listReportsFor(store, post.id)));

  const body: HiddenQueueResponse = {
    posts: posts.map((post, index) => toEntry(post, reports[index] ?? [])),
    nextCursor: window.nextCursor,
    truncated: window.truncated,
    generatedAt: Date.now(),
  };
  return c.json(body);
});

/** Load a post by id or 404. Shared by the two decisions below. */
async function requirePost(c: Context<AppBindings>): Promise<StoredPost> {
  const id = c.req.param('id') ?? '';
  if (!isPostId(id)) throw badRequest('That is not a post id.');

  const post = await getPost(storeFor(c.env), id);
  if (!post) throw notFound('No such post.');
  return post;
}

/**
 * `POST /v1/operator/posts/:id/restore`
 *
 * Reviewed and cleared. The reports are deleted with it, so the same three
 * people cannot re-bury it on the strength of reports already ruled on — without
 * that, restoring would last exactly until the next report arrived and pushed
 * the count back over the line.
 */
operatorRoutes.post('/posts/:id/restore', async (c) => {
  const post = await requirePost(c);
  if (!post.hiddenAt) throw badRequest('That post is not hidden.');

  const store = storeFor(c.env);
  await deleteReportsFor(store, post.id);
  const restored = await restorePost(store, post);

  return c.json({ id: restored.id, hidden: false });
});

/**
 * `DELETE /v1/operator/posts/:id`
 *
 * Reviewed and it really is that bad. `deletePost` removes the D1 row first;
 * foreign-key cascades remove its reports, reactions and topic links in the
 * same transaction, then the archived R2 body goes. A failed second step can
 * only leave an invisible archive orphan.
 */
operatorRoutes.delete('/posts/:id', async (c) => {
  const post = await requirePost(c);
  const store = storeFor(c.env);

  await deletePost(store, post);

  // Only for posts written here. A federated post's home server is the authority
  // on its existence; telling the world *we* deleted someone else's note would be
  // claiming an authority we do not have.
  const config = fediverseConfig(c.env);
  if (config && !post.remote) {
    c.executionCtx.waitUntil(
      deliverToFollowers(store, config, post.authorId, deleteActivity(config, post))
    );
  }

  return c.body(null, 204);
});
