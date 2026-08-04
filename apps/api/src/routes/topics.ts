import { TopicDirectoryResponseSchema, checkTopic, feedModeAt } from '@repo/core';
import type { FeedResponse, TopicDirectoryResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { badRequest } from '../http';
import { recommend } from '../rank/recommend';
import { limitFeedReads } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPosts } from '../storage/posts';
import { readReactionsFor } from '../storage/reactions';
import { blockedIdsFor } from '../storage/moderation';
import { listTopicPosts, readTopicDirectory } from '../storage/topics';
import { toWirePost } from '../wire';
import { validate } from './validate';

export const topicRoutes = new Hono<AppBindings>();

topicRoutes.use('*', optionalSession);
topicRoutes.use('*', limitFeedReads);

const TopicFeedQuerySchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(
    v.pipe(v.string(), v.transform(Number), v.number(), v.integer(), v.minValue(1), v.maxValue(50))
  ),
});

/**
 * `GET /v1/topics` — the directory, sorted by softness.
 *
 * This is where a Threads-style trending list would go, and deliberately does
 * not behave like one: nothing here is ranked by how many posts a topic has or
 * how many reactions they got. The calmest conversations are on top, which means
 * a topic that starts attracting arguments visibly sinks.
 */
topicRoutes.get('/', async (c) => {
  const { summaries } = await readTopicDirectory(c.env.XREND_BUCKET);
  const body: TopicDirectoryResponse = {
    topics: summaries,
    generatedAt: Date.now(),
  };
  return c.json(v.parse(TopicDirectoryResponseSchema, body));
});

/** `GET /v1/topics/:topic` — one topic's posts, ranked like the main feed. */
topicRoutes.get('/:topic', validate('query', TopicFeedQuerySchema), async (c) => {
  const raw = decodeURIComponent(c.req.param('topic'));
  const checked = checkTopic(raw);
  if (!checked.ok) throw badRequest(`Not a usable topic: ${checked.reason}`);

  const { cursor, limit = 20 } = c.req.valid('query');
  const bucket = c.env.XREND_BUCKET;
  const now = new Date();
  const mode = feedModeAt(now);

  const [window, blockedAuthors] = await Promise.all([
    listTopicPosts(bucket, checked.topic, limit * 4, cursor, {
      includeRaw: c.var.violentMode,
    }),
    blockedIdsFor(bucket, c.var.viewerId),
  ]);

  const candidates = window.postIds.flatMap((id) => {
    const meta = window.metas.get(id);
    // The author id is not on the link object, so author rotation cannot apply
    // inside a single topic. Using the post id keeps every candidate distinct
    // rather than making them all look like one prolific author.
    return meta ? [{ id, authorId: id, ...meta }] : [];
  });

  const ranked = recommend(candidates, { now: now.getTime(), mode, limit });

  // Blocking is applied after the fetch here, not in the ranker: topic link
  // metadata has no author id, so the post body is the first place the author
  // is known. A shorter page is the right outcome — padding it would mean
  // serving somebody the person they blocked.
  const posts = (
    await getPosts(
      bucket,
      ranked.map((candidate) => candidate.id)
    )
  ).filter((post) => !blockedAuthors.has(post.authorId));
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
