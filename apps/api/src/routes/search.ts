import { storeFor } from '../storage/store';
import { SearchResponseSchema, topicMatches } from '@repo/core';
import type { SearchResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { limitSearches } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPostsForViewer, searchPostIds } from '../storage/posts';
import { readTopicDirectory } from '../storage/topics';
import { toWirePost } from '../wire';
import { validate } from './validate';

export const searchRoutes = new Hono<AppBindings>();

searchRoutes.use('*', optionalSession);
// The expensive operation lives at the route root. Keeping this method-agnostic
// protects today's GET contract and any POST handler mounted at the same path.
searchRoutes.use('/', limitSearches);

const SearchQuerySchema = v.object({
  q: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  limit: v.optional(
    v.pipe(v.string(), v.transform(Number), v.number(), v.integer(), v.minValue(1), v.maxValue(50))
  ),
});

/**
 * `GET /v1/search?q=`
 *
 * Both halves are complete inside their stated boundary:
 *
 * - **Topics** group the complete D1 relation.
 * - **Posts** use `LIKE` across every body still in the bounded hot window.
 *   `coveredSince` tells the app where that honest boundary starts; bodies older
 *   than it still exist in R2, but are not searchable.
 *
 * Matching runs over the *stored* (cooled) text and the original side by side —
 * searching for what you actually wrote should find your own post even after the
 * cooler rephrased it.
 */
searchRoutes.get('/', validate('query', SearchQuerySchema), async (c) => {
  const { q, limit = 20 } = c.req.valid('query');
  const store = storeFor(c.env);
  const now = Date.now();

  const [{ summaries }, window] = await Promise.all([
    readTopicDirectory(store, { includeRaw: c.var.violentMode }),
    searchPostIds(store, q, limit, {
      includeRaw: c.var.violentMode,
      viewerId: c.var.viewerId,
    }),
  ]);

  const topics = summaries.filter((summary) => topicMatches(summary.name, q)).slice(0, limit);
  const matched = await getPostsForViewer(store, window.postIds, c.var.viewerId, {
    publicView: true,
    includeRaw: c.var.violentMode,
  });

  const body: SearchResponse = {
    query: q,
    topics,
    posts: matched.map(({ post, reactions }) => toWirePost(post, reactions)),
    coveredSince: window.coveredSince,
    generatedAt: now,
  };
  return c.json(v.parse(SearchResponseSchema, body));
});
