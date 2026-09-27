import { storeFor } from '../storage/store';
import {
  TopicDirectoryResponseSchema,
  allowedCategoriesAt,
  checkTopic,
  feedModeAt,
} from '@repo/core';
import type { TopicDirectoryResponse, TopicPostsResponse } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { badRequest } from '../http';
import { limitFeedReads } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { getPostsForViewer } from '../storage/posts';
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
  const { summaries } = await readTopicDirectory(storeFor(c.env), {
    includeRaw: c.var.violentMode,
  });
  const body: TopicDirectoryResponse = {
    topics: summaries,
    generatedAt: Date.now(),
  };
  return c.json(v.parse(TopicDirectoryResponseSchema, body));
});

/**
 * `GET /v1/topics/:topic` — one topic's posts, newest first.
 *
 * Supply order, not a ranking: the server does not rank anything (cups spec
 * §20, Phase 8). Whatever ordering a reader wants happens on the phone.
 */
topicRoutes.get('/:topic', validate('query', TopicFeedQuerySchema), async (c) => {
  // Hono has already percent-decoded the path parameter. Decoding it a second
  // time turned any topic containing a literal `%` (`#100%軟`, or a stray `%`
  // typed into the URL) into a URIError and a 500 — for a string that is at
  // worst an unusable topic, which is a 400 `checkTopic` already knows how to say.
  const raw = c.req.param('topic');
  const checked = checkTopic(raw);
  if (!checked.ok) throw badRequest(`Not a usable topic: ${checked.reason}`);

  const { cursor, limit = 20 } = c.req.valid('query');
  const store = storeFor(c.env);
  const now = new Date();
  const mode = feedModeAt(now);

  // Exactly `limit` rows. The old over-fetch existed because a ranker threw
  // most of the window away; nothing discards candidates now. 宵夜模式 is a
  // server rule, so it is applied in the query itself rather than after it —
  // that way a night page is still a full page instead of a mostly-empty one.
  const [window, blockedAuthors] = await Promise.all([
    listTopicPosts(store, checked.topic, limit, cursor, {
      includeRaw: c.var.violentMode,
      categories: allowedCategoriesAt(mode === 'night_snack'),
    }),
    blockedIdsFor(store, c.var.viewerId),
  ]);

  // Blocking is applied after the fetch here: topic link metadata has no
  // author id, so the post body is the first place the author is known. A
  // shorter page is the right outcome — padding it would mean serving somebody
  // the person they blocked.
  //
  // The topic query already applied moderation and raw visibility. The detail
  // query repeats them atomically, so a post hidden between the reads cannot
  // leak through.
  const page = (
    await getPostsForViewer(store, window.postIds, c.var.viewerId, {
      publicView: true,
      includeRaw: c.var.violentMode,
    })
  ).filter(({ post }) => !blockedAuthors.has(post.authorId));

  const body: TopicPostsResponse = {
    posts: page.map(({ post, reactions }) => toWirePost(post, reactions)),
    nextCursor: window.nextCursor,
    mode,
    generatedAt: now.getTime(),
  };
  return c.json(body);
});
