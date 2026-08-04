import { storeFor } from '../storage/store';
import { feedModeAt } from '@repo/core';
import type { FeedResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { recommend } from '../rank/recommend';
import { limitFeedReads } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPostsForViewer, listCandidates } from '../storage/posts';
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
    v.pipe(
      v.string(),
      v.transform(Number),
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(50)
    )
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
