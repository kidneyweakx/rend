import { SEARCH_SCAN_LIMIT, topicMatches } from '@repo/core';
import type { SearchResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { limitSearches } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPosts, listCandidates } from '../storage/posts';
import { readReactionsFor } from '../storage/reactions';
import { blockedIdsFor } from '../storage/moderation';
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

function matchesText(haystack: string, needle: string): boolean {
  return haystack.toLocaleLowerCase().includes(needle);
}

/**
 * `GET /v1/search?q=`
 *
 * Two halves with very different costs, and the response is explicit about both:
 *
 * - **Topics** are complete. One `list()` over `topics/` covers the whole space.
 * - **Posts** are a bounded scan of the newest {@link SEARCH_SCAN_LIMIT}, because
 *   matching text means opening the object. `scanned` and `scanTruncated` report
 *   exactly what happened so the app can say "只找了最近 N 則" instead of
 *   implying it searched everything.
 *
 * Matching runs over the *stored* (cooled) text and the original side by side —
 * searching for what you actually wrote should find your own post even after the
 * cooler rephrased it.
 */
searchRoutes.get('/', validate('query', SearchQuerySchema), async (c) => {
  const { q, limit = 20 } = c.req.valid('query');
  const needle = q.toLocaleLowerCase();
  const bucket = c.env.XREND_BUCKET;
  const now = Date.now();

  const [{ summaries }, window, blockedAuthors] = await Promise.all([
    readTopicDirectory(bucket),
    listCandidates(bucket, SEARCH_SCAN_LIMIT, undefined, { includeRaw: c.var.violentMode }),
    blockedIdsFor(bucket, c.var.viewerId),
  ]);

  const topics = summaries.filter((summary) => topicMatches(summary.name, q)).slice(0, limit);

  const scannedIds = window.candidates.slice(0, SEARCH_SCAN_LIMIT).map((candidate) => candidate.id);
  const scanned = await getPosts(bucket, scannedIds);

  const matched = scanned
    .filter((post) => {
      // Blocking has to reach search too. Somewhere a blocked person can still
      // be found is not a block, it is a filter on the home feed.
      if (blockedAuthors.has(post.authorId)) return false;
      // Hidden posts are already dropped from the candidate scan by metadata,
      // but search reads bodies, so an in-flight hide is caught here as well.
      if (post.hiddenAt) return false;
      // Same belt-and-braces for 暴力模式 content. The metadata filter above is
      // the real one; this catches a post whose flag was written between the
      // list and the read.
      if (post.raw && !c.var.violentMode) return false;

      return (
        matchesText(post.text, needle) ||
        (post.originalText !== null && matchesText(post.originalText, needle)) ||
        post.topics.some((topic) => topicMatches(topic, q))
      );
    })
    .slice(0, limit);

  const reactions = await readReactionsFor(
    bucket,
    matched.map((post) => post.id),
    c.var.viewerId
  );

  const body: SearchResponse = {
    query: q,
    topics,
    posts: matched.map((post) => toWirePost(post, reactions.get(post.id))),
    scanned: scannedIds.length,
    scanTruncated: window.nextCursor !== null,
    generatedAt: now,
  };
  return c.json(body);
});
