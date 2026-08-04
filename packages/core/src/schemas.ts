// The wire contract, in valibot.
//
// One definition, used twice: the API validates every request and response body
// against these, and the app parses every response through them. When the two
// drift, the app surfaces a real error instead of rendering `undefined` — see
// rule 8, no plausible-looking placeholders.

import * as v from 'valibot';
import { AuthMethodSchema } from './auth';
import { POST_CATEGORIES } from './categories';
import { REACTION_KINDS } from './reactions';
import { MAX_TOPICS_PER_POST, TOPIC_MAX_LENGTH } from './topics';

/** Long enough for a thought, short enough that nobody writes a manifesto. */
export const POST_MAX_LENGTH = 420;

/**
 * How many recent posts a full-text search reads before giving up.
 *
 * R2 has no text index and xrend is not going to pretend it does. Search reads a
 * bounded window of the newest posts and reports exactly how many in `scanned`,
 * with `scanTruncated` set when older posts existed that it never opened. A
 * result set that quietly stopped looking is a lie about what was searched.
 *
 * The number is a subrequest budget, not a guess: matching text needs the post
 * body, so this many R2 GETs happen per query. It fits the Workers paid plan's
 * 1000-subrequest limit with room to spare; on the free plan (50) lower it.
 *
 * Topic search is unaffected — that is one `list()` and is always complete.
 */
export const SEARCH_SCAN_LIMIT = 150;

export const ReactionKindSchema = v.picklist(REACTION_KINDS);
export const PostCategorySchema = v.picklist(POST_CATEGORIES);

export const HeatSignalKindSchema = v.picklist([
  'politics',
  'gender',
  'guilt',
  'hostility',
  'absolutes',
  'exclamation',
  'repetition',
]);

export const HeatSignalSchema = v.object({
  kind: HeatSignalKindSchema,
  match: v.string(),
  weight: v.number(),
});

export const HeatReportSchema = v.object({
  score: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  level: v.picklist(['calm', 'warm', 'hot']),
  signals: v.array(HeatSignalSchema),
});

export const SoftenEngineSchema = v.picklist(['rules', 'gemini-flash']);

export const SoftenChangeSchema = v.object({
  from: v.string(),
  to: v.string(),
  reason: v.picklist(['hostility', 'absolutes', 'exclamation', 'tail']),
});

export const SoftenResultSchema = v.object({
  original: v.string(),
  text: v.string(),
  changes: v.array(SoftenChangeSchema),
  heat: HeatReportSchema,
  residualHeat: HeatReportSchema,
  engine: SoftenEngineSchema,
});

export const ReactionCountsSchema = v.object({
  sip: v.pipe(v.number(), v.integer(), v.minValue(0)),
  melt: v.pipe(v.number(), v.integer(), v.minValue(0)),
  drift: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

export const AuthorSchema = v.object({
  id: v.string(),
  handle: v.string(),
});

export const TopicSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(TOPIC_MAX_LENGTH));

/**
 * Where a post came from when it did not come from xrend.
 *
 * Present on anything pulled in over ActivityPub. The card renders the host and
 * a link to the canonical post, because we cooled somebody else's words and they
 * are entitled to have the real ones one tap away.
 */
export const RemoteOriginSchema = v.object({
  /** The ActivityPub object id — also the dedupe key. */
  objectId: v.string(),
  /** `@someone@mastodon.social`, exactly as it federates. */
  handle: v.string(),
  /** `mastodon.social`. Shown on the card. */
  host: v.string(),
  /** Canonical URL of the original post. */
  url: v.string(),
});

export const PostSchema = v.object({
  id: v.string(),
  author: AuthorSchema,
  /** What the feed renders — already cooled. */
  text: v.string(),
  /** What the author typed. `null` when nothing was changed or they opted out. */
  originalText: v.nullable(v.string()),
  category: PostCategorySchema,
  /** Heat of the stored text, i.e. after softening. Drives the visual damping. */
  heat: HeatReportSchema,
  /** `'none'` means the text was already calm — never claim a rewrite that did not happen. */
  softenedBy: v.picklist(['none', 'rules', 'gemini-flash']),
  createdAt: v.pipe(v.number(), v.integer()),
  reactions: ReactionCountsSchema,
  /** The caller's own reaction, or `null`. */
  viewerReaction: v.nullable(ReactionKindSchema),
  /** Federates out as ActivityPub `Hashtag` tags, unchanged. */
  topics: v.array(TopicSchema),
  /** `null` for a post written in xrend. */
  remote: v.nullable(RemoteOriginSchema),
  /**
   * True when reports pulled this post out of circulation.
   *
   * Always false in a feed, topic or search response — those never rank a hidden
   * post, so there is nothing for the flag to be true about. It exists for
   * 「我的貼文」, the one list that still shows them: drawing a hidden post there
   * like any other would be telling its author their post is up when nobody
   * else can see it.
   */
  hidden: v.boolean(),
});

export const CreatePostInputSchema = v.object({
  text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(POST_MAX_LENGTH)),
  category: PostCategorySchema,
  /** Keep the pre-softening text so readers can long-press to see 原文. */
  keepOriginal: v.optional(v.boolean(), true),
  topics: v.optional(v.pipe(v.array(TopicSchema), v.maxLength(MAX_TOPICS_PER_POST)), []),
});

export const ReactInputSchema = v.object({
  /** `null` removes the caller's reaction. */
  kind: v.nullable(ReactionKindSchema),
});

export const SoftenInputSchema = v.object({
  /**
   * Trimmed exactly like `CreatePostInputSchema.text`.
   *
   * These two must normalise identically or the compose preview softens one
   * string and publishing softens another — the difference is invisible in the
   * UI and shows up as the stored post not matching what was previewed.
   */
  text: v.pipe(v.string(), v.trim(), v.maxLength(POST_MAX_LENGTH)),
});

export const FeedQuerySchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50)), 20),
});

export const FeedModeSchema = v.picklist(['normal', 'night_snack']);

export const FeedResponseSchema = v.object({
  posts: v.array(PostSchema),
  /** `null` when the feed is exhausted — the app shows 「你已經看完了，去睡吧」. */
  nextCursor: v.nullable(v.string()),
  mode: FeedModeSchema,
  /** Which ranker produced this page. `'rules'` today; never claim otherwise. */
  ranker: v.picklist(['rules']),
  generatedAt: v.pipe(v.number(), v.integer()),
});

/**
 * 「我的貼文」.
 *
 * Deliberately not a `FeedResponse`: there is no ranker here and no feed mode.
 * Reusing that shape would mean sending a `ranker` field describing something
 * that never ran, and a `mode` the list does not obey — this is every post one
 * account wrote, newest first, including the ones hidden by reports, because
 * this is the only screen where their author can still reach them.
 */
export const AuthoredPostsResponseSchema = v.object({
  posts: v.array(PostSchema),
  nextCursor: v.nullable(v.string()),
  generatedAt: v.pipe(v.number(), v.integer()),
});

export const TopicSummarySchema = v.object({
  name: v.string(),
  /**
   * Posts counted. When `sampled` is true this is the size of the window we
   * looked at, not a total — the UI must say so rather than print it as a count.
   */
  postCount: v.pipe(v.number(), v.integer(), v.minValue(0)),
  sampled: v.boolean(),
  /** 1 − mean heat over the counted posts. Higher is calmer. */
  softness: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  lastPostAt: v.pipe(v.number(), v.integer()),
});

export const TopicDirectoryResponseSchema = v.object({
  /** Sorted by softness, descending. Never by volume — see `topics.ts`. */
  topics: v.array(TopicSummarySchema),
  generatedAt: v.pipe(v.number(), v.integer()),
});

export const SearchResponseSchema = v.object({
  query: v.string(),
  topics: v.array(TopicSummarySchema),
  posts: v.array(PostSchema),
  /** How many posts were actually read. */
  scanned: v.pipe(v.number(), v.integer(), v.minValue(0)),
  /** True when older posts exist that this search never looked at. */
  scanTruncated: v.boolean(),
  generatedAt: v.pipe(v.number(), v.integer()),
});

export const SessionSchema = v.object({
  userId: v.string(),
  handle: v.string(),
  token: v.string(),
  /** `@u8d9b9551@xrend.example` — how the fediverse addresses this account. */
  fediverseHandle: v.nullable(v.string()),
  /**
   * Which credentials can reach this account. An account with only one is one
   * lost device away from being gone, so Settings nudges toward adding another.
   */
  authMethods: v.array(AuthMethodSchema),
});

/**
 * What 「登出所有裝置」 gives back.
 *
 * A freshly minted token for the device that asked. Bumping the epoch kills
 * every token for the account including the caller's own, and signing someone
 * out of the phone in their hand as the price of securing the one they lost is
 * a good way to make them not do it.
 */
export const SessionTokenSchema = v.object({
  token: v.string(),
});

export const ErrorResponseSchema = v.object({
  error: v.object({
    code: v.string(),
    message: v.string(),
  }),
});

export type Author = v.InferOutput<typeof AuthorSchema>;
export type RemoteOrigin = v.InferOutput<typeof RemoteOriginSchema>;
export type Post = v.InferOutput<typeof PostSchema>;
export type TopicSummary = v.InferOutput<typeof TopicSummarySchema>;
export type TopicDirectoryResponse = v.InferOutput<typeof TopicDirectoryResponseSchema>;
export type SearchResponse = v.InferOutput<typeof SearchResponseSchema>;
export type CreatePostInput = v.InferOutput<typeof CreatePostInputSchema>;
export type ReactInput = v.InferOutput<typeof ReactInputSchema>;
export type SoftenInput = v.InferOutput<typeof SoftenInputSchema>;
export type FeedQuery = v.InferOutput<typeof FeedQuerySchema>;
export type FeedResponse = v.InferOutput<typeof FeedResponseSchema>;
export type AuthoredPostsResponse = v.InferOutput<typeof AuthoredPostsResponseSchema>;
export type Session = v.InferOutput<typeof SessionSchema>;
export type SessionToken = v.InferOutput<typeof SessionTokenSchema>;
export type ErrorResponse = v.InferOutput<typeof ErrorResponseSchema>;
