// 訂閱聯邦來源 — the RSS-reader half of xrend, with xrend's rules still on.
//
// Someone picks a hashtag on an instance, or an account anywhere on the
// fediverse, and its public posts start arriving. What makes it xrend rather
// than a feed reader is that nothing skips the door policy: a hot post is not
// imported at all, a warm one is cooled, the original text stays reachable, and
// 宵夜模式 still applies after 23:00. You choose the source; you do not choose
// to turn the cooler off for it.
//
// `probe` exists because half the fediverse cannot be read anonymously and
// pretending otherwise would be the worst kind of fake data — a subscription
// that looks live and is permanently empty. Nothing is registered until we have
// actually fetched from it and can say what we got.

import type {
  FeedMode,
  SourcePostsResponse,
  SourceProbeResponse,
  SourceSummary,
  SubscriptionsResponse,
} from '@repo/core';
import {
  SourcePostsResponseSchema,
  SourceProbeResponseSchema,
  SubscribeInputSchema,
  SubscriptionsResponseSchema,
  feedModeAt,
  formatSource,
  parseSourceId,
  sourceId,
} from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { runSourceNow } from '../fediverse/bootstrap';
import { readSoftware, readSource } from '../fediverse/read';
import { badRequest, forbidden, notFound } from '../http';
import { limitFeedReads, limitSourceProbes } from '../middleware/rate-limit';
import { optionalSession, requireSession } from '../session';
import { blockedIdsFor } from '../storage/moderation';
import { getPosts } from '../storage/posts';
import { readReactionsFor } from '../storage/reactions';
import {
  MAX_SUBSCRIPTIONS,
  type StoredSource,
  countSubscriptions,
  getSource,
  isSubscribed,
  listSourcePosts,
  listSubscriptions,
  subscribe,
  unsubscribe,
} from '../storage/sources';
import { toWirePost } from '../wire';
import { validate } from './validate';

export const sourceRoutes = new Hono<AppBindings>();

function toSummary(stored: StoredSource): SourceSummary {
  return {
    id: stored.id,
    source: stored.ref,
    label: formatSource(stored.ref),
    category: stored.category,
    addedAt: stored.addedAt,
    lastRunAt: stored.lastRunAt,
    lastImported: stored.lastImported,
    lastProblem: stored.lastProblem,
  };
}

/** Route parameter → a validated ref. Rejects anything `parseSourceId` will not vouch for. */
function refFromParam(raw: string) {
  const ref = parseSourceId(raw);
  if (!ref) throw badRequest('Not a usable source id.');
  return ref;
}

/* ── mine ────────────────────────────────────────────────────────────────── */

sourceRoutes.get('/', requireSession, async (c) => {
  const sources = await listSubscriptions(c.env.XREND_BUCKET, c.var.userId);
  const body: SubscriptionsResponse = {
    sources: sources.map(toSummary).sort((a, b) => b.addedAt - a.addedAt),
    generatedAt: Date.now(),
  };
  return c.json(v.parse(SubscriptionsResponseSchema, body));
});

/* ── probe ───────────────────────────────────────────────────────────────── */

const ProbeInputSchema = v.object({ source: SubscribeInputSchema.entries.source });

/**
 * `POST /v1/sources/probe` — go and look, then say exactly what came back.
 *
 * This is a real request to a real server, which is why it is rate limited
 * harder than anything else here: it is the one route that lets a caller aim
 * xrend's outbound traffic at a host of their choosing.
 *
 * The answer is never optimistic. `usable: 0` with `readable: true` means the
 * source works and had nothing to give right now, and it stays subscribable —
 * a quiet account is not a broken one. `auth_required` means we got a real
 * refusal, which on Mastodon means the instance turned public timelines off,
 * and no amount of retrying will change it.
 */
sourceRoutes.post(
  '/probe',
  requireSession,
  limitSourceProbes,
  validate('json', ProbeInputSchema),
  async (c) => {
    const ref = refFromParam(sourceId(c.req.valid('json').source));
    const [read, software] = await Promise.all([readSource(ref), readSoftware(ref.host)]);

    const body: SourceProbeResponse = {
      source: ref,
      id: sourceId(ref),
      label: formatSource(ref),
      readable: read.ok,
      problem: read.ok ? null : read.problem,
      software,
      usable: read.ok ? read.notes.length : 0,
      sampled: read.ok ? read.sampled : 0,
      checkedAt: Date.now(),
    };
    return c.json(v.parse(SourceProbeResponseSchema, body));
  }
);

/* ── subscribe ───────────────────────────────────────────────────────────── */

/**
 * `POST /v1/sources` — subscribe, and pull the first round immediately.
 *
 * Probed again server-side rather than trusting the probe the client just ran:
 * that result came back over the wire and a subscription is a standing
 * instruction to keep fetching. A source that cannot be read is refused with
 * the reason, so nobody ends up with a row in their list that will never fill.
 */
sourceRoutes.post(
  '/',
  requireSession,
  limitSourceProbes,
  validate('json', SubscribeInputSchema),
  async (c) => {
    const { source, category } = c.req.valid('json');
    const ref = refFromParam(sourceId(source));
    const bucket = c.env.XREND_BUCKET;
    const id = sourceId(ref);

    if (!(await isSubscribed(bucket, c.var.userId, id))) {
      const count = await countSubscriptions(bucket, c.var.userId);
      if (count >= MAX_SUBSCRIPTIONS) {
        throw forbidden(`最多 ${MAX_SUBSCRIPTIONS} 個來源。先移掉一個再加。`);
      }
    }

    const read = await readSource(ref);
    if (!read.ok) {
      throw badRequest(`讀不到這個來源：${read.problem}`);
    }

    const registered = await subscribe(bucket, c.var.userId, ref, category, Date.now());

    // First round now rather than in up to fifteen minutes. Uses the standing
    // category, not the requested one — if this source was already registered,
    // that declaration is the one its posts are filed under.
    c.executionCtx.waitUntil(runSourceNow(c.env, ref, registered.category));

    return c.json({ source: toSummary(registered) }, 201);
  }
);

sourceRoutes.delete('/:id', requireSession, async (c) => {
  const id = sourceId(refFromParam(c.req.param('id')));
  await unsubscribe(c.env.XREND_BUCKET, c.var.userId, id);
  return c.body(null, 204);
});

/* ── read one source ─────────────────────────────────────────────────────── */

const SourceFeedQuerySchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(
    v.pipe(v.string(), v.transform(Number), v.number(), v.integer(), v.minValue(1), v.maxValue(50))
  ),
});

/**
 * `GET /v1/sources/:id/posts` — one source's posts, newest first.
 *
 * Chronological, not ranked: a subscription is a thing someone asked for by
 * name, and reordering it would be answering a different question. The one
 * filter that still applies is 宵夜模式, for the reason on
 * `SourcePostsResponseSchema`.
 *
 * Readable without a subscription — the id is not a secret and the posts are
 * public — but only for a source somebody has registered, so this cannot be
 * used to make xrend fetch from an arbitrary host.
 */
sourceRoutes.get(
  '/:id/posts',
  optionalSession,
  limitFeedReads,
  validate('query', SourceFeedQuerySchema),
  async (c) => {
    const id = sourceId(refFromParam(c.req.param('id')));
    const bucket = c.env.XREND_BUCKET;

    const stored = await getSource(bucket, id);
    if (!stored) throw notFound('沒有人訂閱這個來源。');

    const { cursor, limit = 20 } = c.req.valid('query');
    const now = Date.now();
    const mode: FeedMode = feedModeAt(new Date(now));

    const [window, blockedAuthors] = await Promise.all([
      listSourcePosts(bucket, id, limit, cursor),
      blockedIdsFor(bucket, c.var.viewerId),
    ]);

    const posts = (await getPosts(bucket, window.postIds)).filter((post) => {
      // Hidden posts stay out of every list but 「我的貼文」. The srcposts index
      // holds them because `putPost` writes the link whatever the post's state
      // is — which is the point, so restoring one puts it back here too.
      if (post.hiddenAt) return false;
      // 暴力模式 content stays out unless this reader asked for it. Subscribing
      // to a source is not the same as asking to see it uncooled.
      if (post.raw && !c.var.violentMode) return false;
      if (blockedAuthors.has(post.authorId)) return false;
      if (mode === 'night_snack' && post.category !== 'food_treaty') return false;
      return true;
    });

    const reactions = await readReactionsFor(
      bucket,
      posts.map((post) => post.id),
      c.var.viewerId
    );

    const body: SourcePostsResponse = {
      source: toSummary(stored),
      posts: posts.map((post) => toWirePost(post, reactions.get(post.id))),
      nextCursor: window.nextCursor,
      mode,
      generatedAt: now,
    };
    return c.json(v.parse(SourcePostsResponseSchema, body));
  }
);
