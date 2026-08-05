import { storeFor } from '../storage/store';
import {
  CANDIDATE_LANES,
  CandidateRequestSchema,
  feedModeAt,
  parseSourceId,
  sourceHandle,
  sourceId,
} from '@repo/core';
import type { CandidateResponse, DeliveryReason, FeedResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { operatorSources } from '../fediverse/config';
import { recommend } from '../rank/recommend';
import { limitFeedReads } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPostsForViewer, listCandidateLanes, listCandidates } from '../storage/posts';
import { validate } from './validate';
import { toWirePost } from '../wire';

export const feedRoutes = new Hono<AppBindings>();

feedRoutes.use('*', optionalSession);
feedRoutes.use('*', limitFeedReads);

/** The ranker needs more candidates than it returns — especially at 03:00. */
const CANDIDATES_PER_PAGE = 6;
const MAX_EXCLUDE = 50;

/** Query strings are strings; this is where they stop being strings. */
const FeedQueryWireSchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(
    v.pipe(v.string(), v.transform(Number), v.number(), v.integer(), v.minValue(1), v.maxValue(50))
  ),
  /** Comma-separated ids already on screen, so an overlapping window cannot repeat them. */
  exclude: v.optional(v.string()),
});

function parseExclude(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .slice(0, MAX_EXCLUDE)
  );
}

function deliveryReason(
  lane: (typeof CANDIDATE_LANES)[number],
  candidateSourceId: string | null
): DeliveryReason | null {
  if (lane === 'explore') return { kind: 'explore' };
  if (lane === 'channels') {
    return candidateSourceId ? { kind: 'subscribed_source', sourceId: candidateSourceId } : null;
  }

  const source = candidateSourceId ? parseSourceId(candidateSourceId) : null;
  const label = source ? sourceHandle(source) : null;
  return label ? { kind: 'following', label } : null;
}

function deliveryReasonKey(reason: DeliveryReason): string {
  if (reason.kind === 'following') return `following:${reason.label}`;
  if (reason.kind === 'subscribed_source') return `subscribed_source:${reason.sourceId}`;
  return 'explore';
}

/**
 * `GET /v1/feed?cursor=&limit=&exclude=`
 *
 * Reads a window of post metadata, ranks it, then fetches only the page that
 * survived. See `rank/recommend.ts` for why engagement is not in the ranking.
 */
feedRoutes.get('/', validate('query', FeedQueryWireSchema), async (c) => {
  const { cursor, limit = 20, exclude } = c.req.valid('query');
  const store = storeFor(c.env);
  const now = new Date();
  const mode = feedModeAt(now);

  // Two queries, zero R2 operations. Blocks are a subquery on the first and
  // reactions an aggregate on the second — both used to be one `list()` each,
  // the second one *per post*. See spec.md §2.4.
  const window = await listCandidates(store, limit * CANDIDATES_PER_PAGE, cursor, {
    includeRaw: c.var.violentMode,
    viewerId: c.var.viewerId,
  });

  const ranked = recommend(window.candidates, {
    now: now.getTime(),
    mode,
    limit,
    exclude: parseExclude(exclude),
  });

  const page = await getPostsForViewer(
    store,
    ranked.map((candidate) => candidate.id),
    c.var.viewerId,
    { publicView: true, includeRaw: c.var.violentMode }
  );

  const body: FeedResponse = {
    posts: page.map(({ post, reactions }) => toWirePost(post, reactions)),
    nextCursor: window.nextCursor,
    mode,
    ranker: 'rules',
    generatedAt: now.getTime(),
  };
  return c.json(body);
});

feedRoutes.post('/candidates', validate('json', CandidateRequestSchema), async (c) => {
  const request = c.req.valid('json');
  const store = storeFor(c.env);
  const now = new Date();
  const generatedAt = now.getTime();
  const mode = feedModeAt(now);
  const supply = await listCandidateLanes(store, {
    viewerId: c.var.viewerId,
    now: generatedAt,
    mode,
    need: request.need,
    cursors: request.cursor,
    includeRaw: c.var.violentMode,
    presetSourceIds: operatorSources(c.env).map((source) => sourceId(source.ref)),
    exclude: request.exclude,
  });

  const candidates = new Map<
    string,
    { deliveryReasons: DeliveryReason[]; reasonKeys: Set<string> }
  >();
  for (const lane of CANDIDATE_LANES) {
    for (const candidate of supply.lanes[lane].candidates) {
      const sourceIds = lane === 'explore' ? [null] : candidate.sourceIds;
      for (const candidateSourceId of sourceIds) {
        const reason = deliveryReason(lane, candidateSourceId);
        if (!reason) continue;

        let merged = candidates.get(candidate.id);
        if (!merged) {
          merged = { deliveryReasons: [], reasonKeys: new Set() };
          candidates.set(candidate.id, merged);
        }
        const key = deliveryReasonKey(reason);
        if (!merged.reasonKeys.has(key)) {
          merged.reasonKeys.add(key);
          merged.deliveryReasons.push(reason);
        }
      }
    }
  }

  const page = await getPostsForViewer(store, [...candidates.keys()], c.var.viewerId, {
    publicView: true,
    includeRaw: c.var.violentMode,
    hotOnly: true,
  });

  const body: CandidateResponse = {
    candidates: page.flatMap(({ post, reactions }) => {
      const supplied = candidates.get(post.id);
      return supplied
        ? [
            {
              post: toWirePost(post, reactions),
              deliveryReasons: supplied.deliveryReasons,
            },
          ]
        : [];
    }),
    cursor: {
      following: supply.lanes.following.nextCursor,
      channels: supply.lanes.channels.nextCursor,
      explore: supply.lanes.explore.nextCursor,
      policy: supply.policyCursor,
    },
    exhausted: {
      following: supply.lanes.following.exhausted,
      channels: supply.lanes.channels.exhausted,
      explore: supply.lanes.explore.exhausted,
    },
    coveredSince: {
      following: supply.lanes.following.coveredSince,
      channels: supply.lanes.channels.coveredSince,
      explore: supply.lanes.explore.coveredSince,
    },
    invalidations: supply.invalidations,
    mode,
    generatedAt,
  };
  return c.json(body);
});
