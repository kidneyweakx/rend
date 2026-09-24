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

import { storeFor } from '../storage/store';
import type {
  FeedMode,
  PostCategory,
  SourceRef,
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
import { operatorSources } from '../fediverse/config';
import { readSoftware, readSource } from '@repo/core';
import { badRequest, forbidden, notFound } from '../http';
import { limitFeedReads, limitSourceProbes } from '../middleware/rate-limit';
import { optionalSession, requireSession } from '../session';
import { blockedIdsFor } from '../storage/moderation';
import { getPostsForViewer } from '../storage/posts';
import {
  MAX_SUBSCRIPTIONS,
  type StoredSource,
  countPostsBySource,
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

function toSummary(stored: StoredSource, postCount: number): SourceSummary {
  return {
    id: stored.id,
    source: stored.ref,
    label: formatSource(stored.ref),
    category: stored.category,
    preset: false,
    addedAt: stored.addedAt,
    postCount,
    lastRunAt: stored.lastRunAt,
    lastImported: stored.lastImported,
    lastProblem: stored.lastProblem,
  };
}

/**
 * One of the instance's own sources, as a row.
 *
 * Not in the registry, so there is no `addedAt` and no run history to report —
 * `postCount` is what the row has to say for itself, and it is a real count.
 */
function presetSummary(ref: SourceRef, category: PostCategory, postCount: number): SourceSummary {
  return {
    id: sourceId(ref),
    source: ref,
    label: formatSource(ref),
    category,
    preset: true,
    addedAt: null,
    postCount,
    lastRunAt: null,
    lastImported: null,
    lastProblem: null,
  };
}

/** Route parameter → a validated ref. Rejects anything `parseSourceId` will not vouch for. */
function refFromParam(raw: string) {
  const ref = parseSourceId(raw);
  if (!ref) throw badRequest('Not a usable source id.');
  return ref;
}

/* ── mine ────────────────────────────────────────────────────────────────── */

/**
 * `GET /v1/sources` — the instance's own sources, then this account's.
 *
 * Presets come first and are always present, because the alternative is what
 * this screen used to be: an empty list and a button saying 「go and pick a
 * fediverse server」, which asks somebody to already know what the fediverse is
 * before xrend shows them anything. The sources this instance already reads are
 * the answer to 「what is this tab」, and choosing your own is the step after.
 *
 * Readable as a guest for the same reason — the presets are not personal, and a
 * sign-in wall in front of them would put the empty screen back.
 */
sourceRoutes.get('/', optionalSession, limitFeedReads, async (c) => {
  const store = storeFor(c.env);
  const presets = operatorSources(c.env);
  const mine = c.var.viewerId ? await listSubscriptions(store, c.var.viewerId) : [];

  // Subscriptions win a collision: if somebody subscribed to a source the
  // operator later added, showing it twice would be worse than either row.
  const subscribedIds = new Set(mine.map((source) => source.id));
  const shownPresets = presets.filter((preset) => !subscribedIds.has(sourceId(preset.ref)));

  const counts = await countPostsBySource(store, [
    ...shownPresets.map((preset) => sourceId(preset.ref)),
    ...mine.map((source) => source.id),
  ]);

  const body: SubscriptionsResponse = {
    sources: [
      ...shownPresets
        .map((preset) => presetSummary(preset.ref, preset.category, counts.get(sourceId(preset.ref)) ?? 0))
        // Most productive first: a preset row's whole claim is what it brought.
        .sort((a, b) => b.postCount - a.postCount || a.label.localeCompare(b.label)),
      ...mine
        .map((source) => toSummary(source, counts.get(source.id) ?? 0))
        .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)),
    ],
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
 *
 * That one read is also the first round. It used to be read a third time by
 * the immediate ingest, a moment after this route had read it — three requests
 * to a stranger's server for one tap, counting the client's probe, on hosts
 * like matters.town that block bursts. The notes in hand are the same notes.
 */
sourceRoutes.post(
  '/',
  requireSession,
  limitSourceProbes,
  validate('json', SubscribeInputSchema),
  async (c) => {
    const { source, category } = c.req.valid('json');
    const ref = refFromParam(sourceId(source));
    const store = storeFor(c.env);
    const id = sourceId(ref);

    if (!(await isSubscribed(store, c.var.userId, id))) {
      const count = await countSubscriptions(store, c.var.userId);
      if (count >= MAX_SUBSCRIPTIONS) {
        throw forbidden(`最多 ${MAX_SUBSCRIPTIONS} 個來源。先移掉一個再加。`);
      }
    }

    const read = await readSource(ref);
    if (!read.ok) {
      throw badRequest(`讀不到這個來源：${read.problem}`);
    }

    const registered = await subscribe(store, c.var.userId, ref, category, Date.now());

    // First round now rather than in up to fifteen minutes. Uses the standing
    // category, not the requested one — if this source was already registered,
    // that declaration is the one its posts are filed under.
    c.executionCtx.waitUntil(runSourceNow(c.env, ref, registered.category, read));

    // The real count, not 0: an existing registration already has posts, and
    // this row is what the list shows until the next refresh.
    const counts = await countPostsBySource(store, [registered.id]);
    return c.json({ source: toSummary(registered, counts.get(registered.id) ?? 0) }, 201);
  }
);

sourceRoutes.delete('/:id', requireSession, async (c) => {
  const id = sourceId(refFromParam(c.req.param('id')));
  await unsubscribe(storeFor(c.env), c.var.userId, id);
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
 * public — but only for a source this instance either reads itself or somebody
 * has registered, so this cannot be used to make xrend fetch from an arbitrary
 * host.
 */
sourceRoutes.get(
  '/:id/posts',
  optionalSession,
  limitFeedReads,
  validate('query', SourceFeedQuerySchema),
  async (c) => {
    const ref = refFromParam(c.req.param('id'));
    const id = sourceId(ref);
    const store = storeFor(c.env);

    // A preset is readable without being in the registry — it is one of this
    // instance's own sources, and the 訂閱 tab lists it whether or not anybody
    // has subscribed to anything. Checked against the configured list rather
    // than accepted on trust, so this still cannot name an arbitrary host.
    const preset = operatorSources(c.env).find((source) => sourceId(source.ref) === id);
    const stored = preset ? null : await getSource(store, id);
    if (!preset && !stored) throw notFound('沒有人訂閱這個來源。');

    // Same query and same exclusions as the list screen's count, so tapping a
    // row shows the number the row claimed.
    const postCount = (await countPostsBySource(store, [id])).get(id) ?? 0;
    const summary = stored
      ? toSummary(stored, postCount)
      : presetSummary(ref, preset?.category ?? 'soft_daily', postCount);

    const { cursor, limit = 20 } = c.req.valid('query');
    const now = Date.now();
    const mode: FeedMode = feedModeAt(new Date(now));

    const [window, blockedAuthors] = await Promise.all([
      listSourcePosts(store, id, limit, cursor),
      blockedIdsFor(store, c.var.viewerId),
    ]);

    const page = await getPostsForViewer(store, window.postIds, c.var.viewerId, {
      publicView: true,
      includeRaw: c.var.violentMode,
    });
    const posts = page.filter(({ post }) => {
      // Hidden posts stay out of every list but 「我的貼文」. The row keeps its
      // `source_id` whatever its moderation state is — which is the point, so
      // restoring one puts it back here too.
      if (post.hiddenAt) return false;
      // 暴力模式 content stays out unless this reader asked for it. Subscribing
      // to a source is not the same as asking to see it uncooled.
      if (post.raw && !c.var.violentMode) return false;
      if (blockedAuthors.has(post.authorId)) return false;
      if (mode === 'night_snack' && post.category !== 'food_treaty') return false;
      return true;
    });

    const body: SourcePostsResponse = {
      source: summary,
      posts: posts.map(({ post, reactions }) => toWirePost(post, reactions)),
      nextCursor: window.nextCursor,
      mode,
      generatedAt: now,
    };
    return c.json(v.parse(SourcePostsResponseSchema, body));
  }
);
