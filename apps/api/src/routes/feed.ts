import { storeFor } from '../storage/store';
import {
  CANDIDATE_LANES,
  CandidateRequestSchema,
  feedModeAt,
  parseSourceId,
  sourceHandle,
  sourceId,
} from '@repo/core';
import type { CandidateResponse, DeliveryReason } from '@repo/core';
import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { operatorSources } from '../fediverse/config';
import { fail } from '../http';
import { limitFeedReads } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPostsForViewer, listCandidateLanes } from '../storage/posts';
import { validate } from './validate';
import { toWirePost } from '../wire';

export const feedRoutes = new Hono<AppBindings>();

/**
 * `GET /v1/feed` — gone. The server does not rank anything any more.
 *
 * This used to read a candidate window, score it and hand back a finished page.
 * Ordering now happens on the phone (cups spec §20, Phase 8); the server only
 * supplies, through `POST /v1/feed/candidates`. A 410 rather than a 404 so an
 * old build can tell "this moved" from "this never existed".
 *
 * Registered before the middleware on purpose: saying "gone" needs no session
 * lookup and no rate-limit bookkeeping, so it spends neither.
 */
feedRoutes.get('/', (c) =>
  fail(
    c,
    410,
    'gone',
    'Server-ranked feed was removed: ranking happens on the device now. ' +
      'Fetch candidates with POST /v1/feed/candidates and order them locally.'
  )
);

feedRoutes.use('*', optionalSession);
feedRoutes.use('*', limitFeedReads);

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
