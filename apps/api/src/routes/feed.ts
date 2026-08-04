import { feedModeAt } from '@repo/core';
import type { FeedResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { recommend } from '../rank/recommend';
import { limitFeedReads } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPosts, listCandidates } from '../storage/posts';
import { readReactionsFor } from '../storage/reactions';
import { blockedIdsFor } from '../storage/moderation';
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
  const bucket = c.env.XREND_BUCKET;
  const now = new Date();
  const mode = feedModeAt(now);

  const [window, blockedAuthors] = await Promise.all([
    listCandidates(bucket, limit * CANDIDATES_PER_PAGE, cursor, {
      includeRaw: c.var.violentMode,
    }),
    blockedIdsFor(bucket, c.var.viewerId),
  ]);

  const ranked = recommend(window.candidates, {
    now: now.getTime(),
    mode,
    limit,
    exclude: parseExclude(exclude),
    blockedAuthors,
  });

  const posts = await getPosts(
    bucket,
    ranked.map((candidate) => candidate.id)
  );
  const reactions = await readReactionsFor(
    bucket,
    posts.map((post) => post.id),
    c.var.viewerId
  );

  const body: FeedResponse = {
    posts: posts.map((post) => toWirePost(post, reactions.get(post.id))),
    nextCursor: window.nextCursor,
    mode,
    ranker: 'rules',
    generatedAt: now.getTime(),
  };
  return c.json(body);
});
