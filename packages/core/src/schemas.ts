// The wire contract, in valibot.
//
// One definition, used twice: the API validates every request and response body
// against these, and the app parses every response through them. When the two
// drift, the app surfaces a real error instead of rendering `undefined` — see
// rule 8, no plausible-looking placeholders.

import * as v from 'valibot';
import { POST_CATEGORIES } from './categories';
import { REACTION_KINDS } from './reactions';

/** Long enough for a thought, short enough that nobody writes a manifesto. */
export const POST_MAX_LENGTH = 420;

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
});

export const CreatePostInputSchema = v.object({
  text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(POST_MAX_LENGTH)),
  category: PostCategorySchema,
  /** Keep the pre-softening text so readers can long-press to see 原文. */
  keepOriginal: v.optional(v.boolean(), true),
});

export const ReactInputSchema = v.object({
  /** `null` removes the caller's reaction. */
  kind: v.nullable(ReactionKindSchema),
});

export const SoftenInputSchema = v.object({
  text: v.pipe(v.string(), v.maxLength(POST_MAX_LENGTH)),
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

export const SessionSchema = v.object({
  userId: v.string(),
  handle: v.string(),
  token: v.string(),
});

export const ErrorResponseSchema = v.object({
  error: v.object({
    code: v.string(),
    message: v.string(),
  }),
});

export type Author = v.InferOutput<typeof AuthorSchema>;
export type Post = v.InferOutput<typeof PostSchema>;
export type CreatePostInput = v.InferOutput<typeof CreatePostInputSchema>;
export type ReactInput = v.InferOutput<typeof ReactInputSchema>;
export type SoftenInput = v.InferOutput<typeof SoftenInputSchema>;
export type FeedQuery = v.InferOutput<typeof FeedQuerySchema>;
export type FeedResponse = v.InferOutput<typeof FeedResponseSchema>;
export type Session = v.InferOutput<typeof SessionSchema>;
export type ErrorResponse = v.InferOutput<typeof ErrorResponseSchema>;
