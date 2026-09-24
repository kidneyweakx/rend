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
import { SOURCE_KINDS } from './sources';
import { SOFTEN_TOKEN_MAX_LENGTH, SUBSCRIPTION_STATUSES } from './subscription';
import { MAX_TOPICS_PER_POST, TOPIC_MAX_LENGTH } from './topics';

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
  /**
   * The author's own display name, when the source served one.
   *
   * Optional because rows imported before it existed do not have it, and absent
   * rather than guessed when the source did not say — the card falls back to
   * the handle, which is always true.
   */
  displayName: v.optional(v.pipe(v.string(), v.maxLength(80))),
});

/**
 * How many pictures one post carries.
 *
 * Mastodon's own ceiling, which is where nearly all of these come from. A post
 * that arrived with more keeps the first four — and `remote.url` is one tap away
 * for whatever did not fit.
 */
export const MAX_POST_IMAGES = 4;

/**
 * A picture on somebody else's server.
 *
 * xrend never stores one. `url` points at the origin instance's own media host
 * and the phone loads it from there — an image is a *reference* to the canonical
 * post's media in exactly the way `remote.url` is a reference to the post. There
 * is no upload path, no R2 object and no proxy.
 *
 * Everything but `url` is nullable because the two ingest paths know different
 * amounts: Mastodon's API hands over dimensions, alt text and a blurhash, while
 * a bare ActivityPub `Document` often carries none of them. A missing value is
 * null and the card handles not knowing — it never guesses a shape or invents a
 * description (rule 8).
 */
export const PostImageSchema = v.object({
  /** Always `https:`. Loaded by the phone, directly from the origin instance. */
  url: v.pipe(v.string(), v.url()),
  /**
   * Intrinsic size, so the card can reserve the right box before the bytes
   * arrive. Both or neither — an aspect ratio needs the pair, and half of one is
   * worse than none because it looks like an answer.
   */
  width: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))),
  height: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))),
  /** The author's own description. Never generated — null when they wrote none. */
  alt: v.nullable(v.string()),
  /** BlurHash, when the origin published one. Drawn while the bytes are in flight. */
  blurhash: v.nullable(v.string()),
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
   * Pictures attached to the original post, hotlinked from its own server.
   *
   * Always empty for a post written in xrend: there is no upload path, so a
   * local post cannot have one. Non-empty only on federated posts, and even then
   * the URLs address the origin instance — nothing here is served by xrend.
   *
   * The softener does not touch these. It rewrites Chinese text and has no
   * opinion about a photograph, so the honest position is that an image arrives
   * exactly as its author published it. What keeps the obvious hole shut is
   * upstream of this field: a post whose author marked it sensitive, or attached
   * a content warning to, is refused at the door rather than un-warned.
   *
   * Optional-with-default rather than required, and the asymmetry is the point:
   * `InferOutput` is non-optional, so the API still cannot build a `Post` without
   * deciding this, while a *parse* of a body that predates the field succeeds and
   * gets `[]`. Two readers depend on that. A Worker deploy is instant but an app
   * update rolls out over days, so a required field here would mean the old
   * server breaks every new install — and a Worker rollback would break them all
   * again. The same tolerance keeps an upgrade from invalidating the MMKV
   * viewport and the SQLite reservoir, which validate cached posts through this
   * schema and would otherwise drop every row written by the previous build.
   *
   * `[]` is the honest default: a post stored before the ingest read attachments
   * has no pictures on record, which is exactly what an empty list says.
   */
  images: v.optional(v.array(PostImageSchema), []),
  /**
   * Imported without being cooled — 暴力模式 content.
   *
   * Normally impossible: a hot post is refused at the door rather than softened
   * and reposted. These exist only because somebody turned 暴力模式 on, and the
   * server keeps them out of every other account's feed, topics and search.
   *
   * `text` on a raw post is the author's actual words, `softenedBy` is `'none'`
   * and `heat.level` is usually `'hot'` — so the card can damp it visually and
   * say what it is. A raw post that renders like a cooled one would be the lie:
   * `softenedBy` says what happened, always (rule 8).
   */
  raw: v.boolean(),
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
  /**
   * Hosts of linked accounts to also publish this to.
   *
   * What goes out is the *softened* text, the same as what federates from this
   * instance — you asked xrend to publish, and sending the draft it cooled
   * would be overruling the choice you made by publishing here at all.
   *
   * Empty by default: cross-posting is per-post and opt-in, never a standing
   * setting that quietly keeps mirroring you somewhere.
   */
  crossPostTo: v.optional(v.pipe(v.array(v.string()), v.maxLength(4)), []),
  /**
   * The token `POST /v1/soften` handed back with an AI rewrite of this exact
   * `text`. With it, the server stores that rewrite instead of running the
   * rules softener — without calling the model a second time, so the post is
   * provably the preview (spec §3.3).
   *
   * Only ever an upgrade of the rewrite, never of the gate: a draft that is
   * `hot` is 422 with or without one. A token that does not verify, has
   * expired, or was minted for different text is ignored and the post is
   * cooled by the rules — and `softenedBy` says `rules`.
   */
  softenToken: v.optional(v.pipe(v.string(), v.maxLength(SOFTEN_TOKEN_MAX_LENGTH))),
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
  /**
   * 「用 AI 再軟一次」. Off by default: the live preview is the local rules
   * engine, and a model call is something the author asks for, once, by
   * pressing the button — not something typing quietly spends (spec §3.3).
   *
   * Inert when the instance has no Gemini configured, and falls back to the
   * rules result when this month's free quota is gone. `engine` in the
   * response is what actually ran.
   */
  useAi: v.optional(v.boolean(), false),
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

/* ── Candidate API ────────────────────────────────────────────────────────── */

// `POST /v1/feed/candidates` — supply, not a feed.
//
// The server answers "these are safe, visible, unspent posts" and nothing more.
// Ordering, weighting and every personal judgement happen on the device, which
// is why this section has no `ranker` field and no `limit`-shaped promise about
// what the user will end up seeing.
//
// One asymmetry runs through the whole section, and it is deliberate:
//
// - **Requests are `strictObject`.** An unknown key is rejected, not dropped.
//   The privacy boundary in §4.1 is a promise about what the server *cannot*
//   receive, and a field that is silently ignored is a field somebody can start
//   sending — and somebody else can start reading — without anything failing.
// - **Responses are `v.object`.** An unknown key is ignored, so a device
//   running last month's build keeps working against a server that grew a
//   field. Strictness here would buy nothing and cost every slow upgrader.

/**
 * The three supply lanes.
 *
 * A lane says *where a post came from*, not where it will be shown. The device
 * keeps one reservoir shared by every cup and reports its shortfall per lane,
 * so what travels is 「following 少 30 篇」 — never which cup is thirsty, and
 * never why.
 */
export const CANDIDATE_LANES = ['following', 'channels', 'explore'] as const;

export const CandidateLaneSchema = v.picklist(CANDIDATE_LANES);

/** Most one lane may ask for in one sync. */
export const CANDIDATE_NEED_PER_LANE_MAX = 40;

/**
 * Most all three lanes may ask for together — and therefore the most posts one
 * response may carry (§5.4.2).
 *
 * Below 3 × `CANDIDATE_NEED_PER_LANE_MAX` on purpose: these are two different
 * limits doing two different jobs. The per-lane cap stops one lane from
 * monopolising a sync; the total caps selected candidates and the response
 * body. Server-side visibility filters may inspect a larger bounded hot-index
 * window, but they never increase the number of candidate bodies returned. A
 * client that wants a full 40 from one lane has to want less from the others.
 */
export const CANDIDATE_NEED_TOTAL_MAX = 90;

/**
 * Most post ids a request may exclude.
 *
 * `exclude` is bandwidth, not correctness. Duplicates are prevented by the lane
 * cursors and by the client de-duplicating on post id when it merges — seeing
 * the same post twice means `exclude` did not reach that far, which is expected
 * rather than a bug. So the cap is not a compromise to be widened later: sending
 * the whole reservoir would tell the server exactly what this device is holding,
 * which is the thing §4.1 exists to prevent.
 */
export const CANDIDATE_EXCLUDE_MAX = 200;

/**
 * Most invalidations one response itemises before it stops itemising.
 *
 * Past this the server sets `resetReservoir` instead. That is the opposite of a
 * truncation: a short list plus a flag that says 「這批不完整，全部丟掉」 is
 * honest, a short list presented as the whole set is the silent-truncation lie
 * that `coveredSince` exists to prevent elsewhere.
 */
export const CANDIDATE_INVALIDATIONS_MAX = 200;

/** An opaque server-minted position. Bounded because we mint it. */
const CandidateCursorValueSchema = v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(512)));

/**
 * Where each lane, and the policy stream, left off — as the request sends it.
 *
 * `null` and absent mean the same thing: start from the top. A device that has
 * never synced has nothing to send, and making it spell out four nulls to say so
 * is ceremony.
 *
 * `policy` is not a lane. It marks how far this device has caught up on
 * hide / delete / block events, so invalidations come back in the same request
 * as the candidates they invalidate — one round trip that either succeeds
 * whole or fails whole, rather than a second call that can fail on its own and
 * leave the device rendering something the server has already withdrawn.
 */
export const CandidateCursorInputSchema = v.strictObject({
  following: v.optional(CandidateCursorValueSchema, null),
  channels: v.optional(CandidateCursorValueSchema, null),
  explore: v.optional(CandidateCursorValueSchema, null),
  policy: v.optional(CandidateCursorValueSchema, null),
});

const LaneNeedSchema = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(CANDIDATE_NEED_PER_LANE_MAX)
);

/**
 * How short each lane's raw inventory is.
 *
 * Counted *before* cup, avoid and semantic filtering, and never converted
 * through the current recipe's sweetness — the number has to mean the same
 * thing whichever cup happens to be open, or the shape of the request starts
 * describing the recipe.
 *
 * Zero is the default for a missing lane, and the whole object defaults to
 * zeroes. Under-serving is the safe failure here, the same way `includeRaw`
 * defaults to false on the server's own candidate queries: a request that
 * forgot to say what it wants gets nothing, not the maximum.
 */
export const CandidateNeedSchema = v.pipe(
  v.strictObject({
    following: v.optional(LaneNeedSchema, 0),
    channels: v.optional(LaneNeedSchema, 0),
    explore: v.optional(LaneNeedSchema, 0),
  }),
  v.check(
    (need) => need.following + need.channels + need.explore <= CANDIDATE_NEED_TOTAL_MAX,
    `Total need across lanes must not exceed ${CANDIDATE_NEED_TOTAL_MAX}`
  )
);

/**
 * The §4.1 roll call: fields this API refuses outright.
 *
 * `strictObject` is what actually enforces it, and it enforces more than this —
 * every unknown key is rejected, including the ones nobody has invented yet. The
 * list is here because the boundary is a product commitment rather than a
 * side-effect of a validator setting: it names the things that must never travel
 * so the test can prove each one bounces, and so a route can answer with a
 * specific error rather than a generic parse failure.
 *
 * Removing `strictObject` would not fail a type check. Removing it and finding
 * this list still red in CI is the point.
 */
export const FORBIDDEN_CANDIDATE_REQUEST_FIELDS = [
  // Cups: which one, what it is called, how many there are.
  'cupId',
  'cupIds',
  'cupName',
  'cups',
  'cupCount',
  // Recipe.
  'sweetness',
  'ice',
  'iceLevel',
  'toppings',
  'avoid',
  'avoidKeywords',
  // On-device model output.
  'embedding',
  'embeddings',
  'similarity',
  'cosineSimilarity',
  'score',
  'scores',
  // Behaviour we do not merely refuse to rank on — we never collect it (§3.3).
  'dwell',
  'dwellMs',
  'scrollVelocity',
  'viewability',
  // 「多一點／少一點」 stays on the device.
  'feedback',
  // The client's ranking, in either form: the reasons, or the order itself.
  'explanation',
  'rankingExplanation',
  'ranking',
] as const;

/**
 * What a sync asks for.
 *
 * POST rather than GET because three cursors, three counts and up to 200 ids do
 * not belong in a URL — the request is read-only regardless.
 *
 * Guests send no `Authorization` header at all: Following comes back empty and
 * Channels holds only the instance's presets, without the server having to be
 * told that this device has no account.
 */
export const CandidateRequestSchema = v.strictObject({
  cursor: v.optional(CandidateCursorInputSchema, {
    following: null,
    channels: null,
    explore: null,
    policy: null,
  }),
  need: v.optional(CandidateNeedSchema, {
    following: 0,
    channels: 0,
    explore: 0,
  }),
  exclude: v.optional(
    v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(128))),
      v.maxLength(CANDIDATE_EXCLUDE_MAX)
    ),
    []
  ),
});

/** Cursors as the response echoes them. `null` means that lane is spent. */
export const CandidateCursorSchema = v.object({
  following: CandidateCursorValueSchema,
  channels: CandidateCursorValueSchema,
  explore: CandidateCursorValueSchema,
  policy: CandidateCursorValueSchema,
});

/**
 * Why a post was supplied — the path it travelled, not a recommendation.
 *
 * 「你追蹤的人發的」 is a fact about acquisition. 「為你推薦」 would be a claim
 * about the reader, and the server has nothing to base one on. Everything that
 * could be mistaken for the second kind — topping match, length fit, freshness —
 * is computed on the device and never appears here.
 *
 * A post that arrives down several lanes is sent once with several reasons. The
 * body is not duplicated and no reason is invented to fill a lane that came back
 * empty (§5.4.2).
 *
 * `following` carries a label because for a remote actor the handle *is* the
 * identity; `subscribed_source` carries the canonical source id because a
 * source's label is derived and the device already holds the subscription list
 * it can be derived from. Preset sources also arrive as `subscribed_source`:
 * whether a source is a preset lives on `SourceSummary.preset`, and encoding it
 * a second time here would give it a second chance to disagree with itself.
 */
/**
 * `via: 'device'` — this phone fetched the post itself, from a source only this
 * phone knows about.
 *
 * The server never sets it; it exists so the device can tell its own supply
 * apart from the server's. That matters for more than the card: the candidate
 * request's `need` is computed from how much server supply the reservoir holds,
 * and if device-fetched posts counted towards it, the size of every request
 * would drop in step with how much this person reads privately — the one thing
 * fetching on the device exists to keep from the server.
 */
const DeliveryViaSchema = v.optional(v.literal('device'));

export const DeliveryReasonSchema = v.variant('kind', [
  v.object({
    kind: v.literal('following'),
    /** `@someone@example.social` — the followed actor, as it federates. */
    label: v.string(),
    via: DeliveryViaSchema,
  }),
  v.object({
    kind: v.literal('subscribed_source'),
    /** `tag:example.social:%E5%92%96%E5%95%A1`. Matches `SourceSummary.id`. */
    sourceId: v.string(),
    via: DeliveryViaSchema,
  }),
  /**
   * Everything visible that cleared the instance's own floor. No label: there
   * is no relationship to name, and inventing one would turn a supply path into
   * a claim about the reader.
   */
  v.object({ kind: v.literal('explore') }),
]);

export const CandidateSchema = v.object({
  /**
   * The whole existing `Post`, unchanged.
   *
   * The device ranks on `heat`, `category`, `createdAt`, `topics` and text. It
   * may render `reactions` and `viewerReaction`, and it must not read either as
   * a ranking input — that rule moved to the client along with the ranker, it
   * did not lapse.
   */
  post: PostSchema,
  /** At least one: a candidate the server cannot account for is a bug. */
  deliveryReasons: v.pipe(v.array(DeliveryReasonSchema), v.minLength(1)),
});

/**
 * Per lane: this lane has no more to give under the current cursor.
 *
 * A lane that ran into the hot-window edge is exhausted, not paginating. Handing
 * back a cursor there would send the device round again for nothing.
 */
export const CandidateExhaustionSchema = v.object({
  following: v.boolean(),
  channels: v.boolean(),
  explore: v.boolean(),
});

/**
 * Per lane: the oldest post body this lane could have reached, same contract as
 * `SearchResponse.coveredSince`.
 *
 * The candidate window is a window, not an archive. Following someone does not
 * reach posts they wrote two years ago, because `evictColdBodies()` clears
 * `posts.text` at whichever of its two gates arrives first — 180 days or 400k
 * rows — and the row-count gate is driven by other people's servers, so the real
 * edge can be far newer than 180 days. This value is **measured** from the
 * cutoff that eviction actually applied, never the configured constant: printing
 * 「找了 180 天內的貼文」 while the true window is three weeks is a confident
 * number about something we did not look at.
 *
 * `null` when there is no measured cutoff yet — the device says nothing about
 * coverage rather than guessing a date. Nullable, but never absent: a lane that
 * omits the field is a lane that truncated without saying so.
 */
export const CandidateCoverageSchema = v.object({
  following: v.nullable(v.pipe(v.number(), v.integer())),
  channels: v.nullable(v.pipe(v.number(), v.integer())),
  explore: v.nullable(v.pipe(v.number(), v.integer())),
});

/**
 * What the device must withdraw before it renders anything from this sync.
 *
 * Hidden, deleted and blocked all reach the device late by construction — it is
 * holding a local copy of something the server has since taken down. These
 * arrive in the same request as the candidates so the withdrawal cannot fail
 * separately from the delivery, and they are applied first.
 *
 * `resetReservoir` is the honest overflow: the policy cursor fell outside the
 * 8-day tombstone retention, the site-wide policy version moved, or there were
 * more than `CANDIDATE_INVALIDATIONS_MAX` events to name. The device throws the
 * whole reservoir away. When it is true the two lists are advisory — the reset
 * already supersedes them — and neither is a complete account of what changed,
 * which is exactly what the flag says.
 */
export const CandidateInvalidationsSchema = v.pipe(
  v.object({
    postIds: v.pipe(v.array(v.string()), v.maxLength(CANDIDATE_INVALIDATIONS_MAX)),
    authorIds: v.pipe(v.array(v.string()), v.maxLength(CANDIDATE_INVALIDATIONS_MAX)),
    resetReservoir: v.boolean(),
  }),
  v.check(
    (invalidations) =>
      invalidations.resetReservoir ||
      invalidations.postIds.length + invalidations.authorIds.length <= CANDIDATE_INVALIDATIONS_MAX,
    `Total itemised invalidations must not exceed ${CANDIDATE_INVALIDATIONS_MAX} without a reservoir reset`
  )
);

/**
 * What a sync gets back.
 *
 * **No `ranker`.** `FeedResponse` carries one because the server really does
 * rank that feed and the field names which ranker ran. Nothing ranks here — the
 * array order is supply order and is explicitly not UI order — so a `ranker`
 * field would be describing a step that did not happen, which is rule 8 with a
 * schema around it (§3.1.2).
 *
 * `mode` stays, and stays authoritative: 宵夜模式 is a server rule, and a
 * candidate API that shipped everything after 23:00 for the device to sort out
 * would be the hole in the one rule the whole app is built on.
 */
export const CandidateResponseSchema = v.object({
  candidates: v.pipe(v.array(CandidateSchema), v.maxLength(CANDIDATE_NEED_TOTAL_MAX)),
  cursor: CandidateCursorSchema,
  exhausted: CandidateExhaustionSchema,
  coveredSince: CandidateCoverageSchema,
  invalidations: CandidateInvalidationsSchema,
  mode: FeedModeSchema,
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
  /** Oldest post body covered by the bounded D1 search window, or null when empty. */
  coveredSince: v.nullable(v.pipe(v.number(), v.integer())),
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
  /**
   * 暴力模式 — this account reads the fediverse uncooled.
   *
   * Read-side only, and the server is the authority. It changes what *you* see,
   * never what anyone else sees, and never what may be published: the compose
   * 422 on a hot draft, 宵夜模式 and the 防捲 lock are all untouched by it. See
   * `routes/account.ts`.
   *
   * Optional because **this schema is also a storage format**: the app keeps the
   * session in MMKV and re-parses it on every launch, so a required field added
   * here rejects every session written by an older build and silently signs
   * everyone out on upgrade. New fields on `SessionSchema` need a default, the
   * same way `hydrate()` fills in fields on the API's stored shapes.
   */
  violentMode: v.optional(v.boolean(), false),
});

/**
 * 暴力模式 の on/off.
 *
 * Its own route rather than a general settings blob, because it is the one
 * preference that changes what the server will serve — every other setting is
 * the client's business.
 */
export const ViolentModeInputSchema = v.object({
  enabled: v.boolean(),
});

export const ViolentModeResponseSchema = v.object({
  enabled: v.boolean(),
  /**
   * How many uncooled posts are in the archive right now.
   *
   * A real count from a real scan, or `null` when the scan hit its bound —
   * never an estimate. Turning the mode on and seeing 0 is a legitimate answer
   * (the next cron round is when they arrive), and it has to be tellable apart
   * from "we did not look".
   */
  rawPosts: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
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

/* ── 聯邦訂閱 ─────────────────────────────────────────────────────────────── */

export const SourceKindSchema = v.picklist(SOURCE_KINDS);

export const SourceRefSchema = v.variant('kind', [
  v.object({ kind: v.literal('tag'), host: v.string(), tag: v.string() }),
  v.object({ kind: v.literal('actor'), host: v.string(), user: v.string() }),
]);

/**
 * Why a source cannot be read, in the words we are willing to stand behind.
 *
 * `auth_required` is its own case rather than folded into `unreachable` because
 * it is the common one and the honest one: g0v.social serves 422 to anonymous
 * callers on every timeline endpoint, and telling someone "we couldn't reach it"
 * would send them off to check their spelling of a hostname that is fine.
 */
export const SourceProblemSchema = v.picklist([
  'unreachable',
  'auth_required',
  'not_found',
  /** Reached it, but it does not serve this kind of source. */
  'unsupported',
  /** Reached it and it works — there is just nothing public there right now. */
  'empty',
]);

export const SourceProbeResponseSchema = v.object({
  source: SourceRefSchema,
  id: v.string(),
  label: v.string(),
  readable: v.boolean(),
  /** `null` exactly when `readable` is true. */
  problem: v.nullable(SourceProblemSchema),
  /**
   * Server software, from nodeinfo. `null` when nodeinfo was not served or not
   * read — never inferred from the URL shape.
   */
  software: v.nullable(v.string()),
  /**
   * Posts this probe actually saw and could have imported, out of `sampled`.
   *
   * Both numbers are real counts from the one request the probe made, not an
   * estimate of what the source holds. A source with `usable: 0` is subscribable
   * — it may simply be quiet — and the UI says so rather than implying volume.
   */
  usable: v.pipe(v.number(), v.integer(), v.minValue(0)),
  sampled: v.pipe(v.number(), v.integer(), v.minValue(0)),
  checkedAt: v.pipe(v.number(), v.integer()),
});

export const SourceSummarySchema = v.object({
  id: v.string(),
  source: SourceRefSchema,
  /** `#貓 · klog.tw`. Rendered as-is; the app does not rebuild it. */
  label: v.string(),
  /**
   * Which xrend category this source's posts land in.
   *
   * Declared by whoever registered the source, never inferred from the content —
   * the same rule the operator's own sources follow. A later subscriber adopts
   * the standing declaration rather than overriding it, so one source cannot be
   * two categories at once depending on who is reading.
   */
  category: PostCategorySchema,
  /**
   * Whether this is one of the instance's own sources rather than one somebody
   * subscribed to.
   *
   * Presets are what the 訂閱 tab has on it before anyone has chosen anything —
   * opening that screen onto an empty list and a 「go pick a fediverse server」
   * button asks people to already know what the fediverse is. They cannot be
   * unsubscribed from, because they are not a subscription: they are what this
   * instance reads, and the operator decides that in `FEDIVERSE_SOURCES`.
   */
  preset: v.boolean(),
  /** `null` for a preset — nobody added it, so there is no date to show. */
  addedAt: v.nullable(v.pipe(v.number(), v.integer())),
  /**
   * Posts attributed to this source. Exact — `post_sources` is indexed and
   * keeps every acquisition path when one object arrives through several.
   *
   * Deliberately *not* shown next to a preset. Posts imported before sources
   * were attributed carry no `source_id`, and their source cannot be recovered:
   * a hashtag timeline returns posts from whatever instance the author is on,
   * so the host on a post says nothing about which source fetched it. Beside a
   * long-running preset this number would read as a total and is not one. It is
   * here because it orders the list — a source that is producing belongs above
   * one that is not.
   */
  postCount: v.pipe(v.number(), v.integer(), v.minValue(0)),
  /**
   * When ingest last completed a round against this source, and what it got.
   * `null` before the first round — the UI says 「還沒抓過」 rather than 0.
   *
   * Always `null` for a preset: those are not in the registry, so no run is
   * recorded against them. `postCount` is what a preset row shows instead.
   */
  lastRunAt: v.nullable(v.pipe(v.number(), v.integer())),
  lastImported: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  /** The failure from the last round, if it failed. Shown verbatim. */
  lastProblem: v.nullable(SourceProblemSchema),
});

export const SubscriptionsResponseSchema = v.object({
  sources: v.array(SourceSummarySchema),
  generatedAt: v.pipe(v.number(), v.integer()),
});

/**
 * One subscribed source's posts, newest first.
 *
 * Carries `mode` because 宵夜模式 applies here too. A subscription reader that
 * kept serving everything after 23:00 would be the hole in the one rule the
 * whole app is built around — 「我只是在看訂閱」 is exactly how you end up
 * scrolling at 2am. When the mode is `night_snack` this list is food only, and
 * the screen says so rather than looking mysteriously short.
 */
export const SourcePostsResponseSchema = v.object({
  source: SourceSummarySchema,
  posts: v.array(PostSchema),
  nextCursor: v.nullable(v.string()),
  mode: FeedModeSchema,
  generatedAt: v.pipe(v.number(), v.integer()),
});

/** What `POST /v1/sources` answers: the registration as it now stands. */
export const SubscribeResponseSchema = v.object({
  source: SourceSummarySchema,
});

export const SubscribeInputSchema = v.object({
  source: SourceRefSchema,
  /**
   * Only used when nobody has registered this source yet. When it already
   * exists, the response carries the standing category and this is ignored —
   * see `SourceSummary.category`.
   */
  category: PostCategorySchema,
});

/**
 * One server, as FediDB describes it.
 *
 * Every field is copied from their payload or omitted; nothing is derived. The
 * counts are FediDB's, sampled whenever they last crawled, which is why
 * `lastSeenAt` travels with them — a stale count presented as current is the
 * kind of confident-looking number rule 8 exists to stop.
 */
export const DirectoryServerSchema = v.object({
  domain: v.string(),
  software: v.nullable(v.string()),
  description: v.nullable(v.string()),
  users: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  monthlyActive: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  posts: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  openRegistration: v.nullable(v.boolean()),
  lastSeenAt: v.nullable(v.pipe(v.number(), v.integer())),
});

export const DirectoryResponseSchema = v.object({
  servers: v.array(DirectoryServerSchema),
  /** FediDB's opaque cursor. `null` at the end of the list. */
  nextCursor: v.nullable(v.string()),
  /** Named so the UI can credit it — this is somebody else's index, not ours. */
  provider: v.literal('fedidb.org'),
  generatedAt: v.pipe(v.number(), v.integer()),
});

/* ── 連結的帳號 ───────────────────────────────────────────────────────────── */

/**
 * An account on another server that this xrend account has connected, and can
 * publish as.
 *
 * The token behind it never appears here. What the app needs is who you are
 * over there and when you connected — the credential itself has no business
 * leaving the Worker, and a shape that cannot carry it cannot leak it.
 */
export const LinkedAccountSchema = v.object({
  host: v.string(),
  /** `@someone@klog.tw`, as that server spells it. */
  handle: v.string(),
  /** The display name over there, when the server gave one. */
  name: v.nullable(v.string()),
  linkedAt: v.pipe(v.number(), v.integer()),
});

export const LinkedAccountsResponseSchema = v.object({
  accounts: v.array(LinkedAccountSchema),
  generatedAt: v.pipe(v.number(), v.integer()),
});

export const StartLinkInputSchema = v.object({
  host: v.pipe(v.string(), v.trim(), v.minLength(3), v.maxLength(253)),
});

export const StartLinkResponseSchema = v.object({
  /** Open this in a real browser session — never a webview you control. */
  authorizeUrl: v.string(),
  /** Echoed back on completion; the server checks it and burns it. */
  state: v.string(),
  host: v.string(),
});

export const CompleteLinkInputSchema = v.object({
  code: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2048)),
  state: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256)),
});

/**
 * Where a post went besides xrend.
 *
 * Reported per host with whether it actually landed. A cross-post that failed
 * has to say so — the xrend post exists either way, and quietly implying it
 * reached somewhere it did not is the same class of lie as a fake count.
 */
export const CrossPostResultSchema = v.object({
  host: v.string(),
  delivered: v.boolean(),
  /** The canonical URL over there, when it worked. */
  url: v.nullable(v.string()),
});

/* ── 訂閱（幫忙付水費）──────────────────────────────────────────────────────── */

/**
 * The server's answer, never the client's. There is deliberately no field on
 * any *input* schema that says whether the caller is a subscriber — see
 * invariant B7.
 */
export const SubscriptionStatusSchema = v.picklist(SUBSCRIPTION_STATUSES);

export const AiQuotaSchema = v.object({
  /** Null for a subscriber — there is no count to show, and the app shows none. */
  limit: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  used: v.pipe(v.number(), v.integer(), v.minValue(0)),
  remaining: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  /** Start of the next Taipei-time month. There is no reset job; it is a new row. */
  resetsAt: v.pipe(v.number(), v.integer()),
});

/** `GET /v1/subscription`. */
export const SubscriptionStateSchema = v.object({
  status: SubscriptionStatusSchema,
  expiresAt: v.nullable(v.pipe(v.number(), v.integer())),
  /**
   * Null when this instance has no AI softening at all. That is "the feature
   * does not exist here", not "you have zero left" — the button should not be
   * drawn rather than drawn disabled.
   */
  aiQuota: v.nullable(AiQuotaSchema),
});

/** `POST /v1/subscription/refresh` — 還原購買, and recovery from a lost webhook. */
export const SubscriptionRefreshResponseSchema = v.object({
  status: SubscriptionStatusSchema,
  expiresAt: v.nullable(v.pipe(v.number(), v.integer())),
});

/**
 * `POST /v1/soften`. A `SoftenResult` plus the two things the AI button needs.
 */
export const SoftenResponseSchema = v.object({
  ...SoftenResultSchema.entries,
  /**
   * Present only when `engine` is `gemini-flash`. Send it back as
   * `CreatePostInput.softenToken` to publish exactly this text. A rules result
   * needs none: publishing recomputes the same thing.
   */
  token: v.optional(v.string()),
  /**
   * Present only when this instance has AI softening. Absent ⇒ hide the button.
   * Reflects any quota this very call spent.
   */
  quota: v.optional(AiQuotaSchema),
});

/* ── 資訊提醒: best-effort OS wake（client-owned feed spec §15.3）─────────────── */
//
// The server's part is a token and a nudge. It never learns *why* a device
// wants waking — which cup, which topping, which keywords — nor *when* the
// person is asleep: quiet hours live only on the device. The push itself is
// content-free (`PushWakeData`), and the device decides locally, after one
// bounded candidate sync, whether anything is worth a notification.
//
// Same asymmetry as the candidate section: requests are `strictObject`, so a
// field that must never travel bounces instead of being silently dropped.

/** Most wakes one device receives per Taipei day. §15.3: 每裝置最多兩次 wake windows／日. */
export const PUSH_WAKES_PER_DAY_MAX = 2;

/** Most push devices one account keeps. Registering past it evicts the stalest. */
export const PUSH_DEVICES_PER_ACCOUNT_MAX = 10;

/**
 * An Expo push token — `ExponentPushToken[…]` (or the newer `ExpoPushToken[…]`).
 * The Expo push service is the only transport, so nothing else is a token here.
 */
export const ExpoPushTokenSchema = v.pipe(
  v.string(),
  v.maxLength(256),
  v.regex(/^Expo(?:nent)?PushToken\[[^[\]\s]{1,200}\]$/, 'Not an Expo push token')
);

/**
 * The §4.1 roll call for the push routes: everything the candidate API refuses,
 * plus the schedule and interest fields a notification feature is tempted to
 * collect. `strictObject` rejects these and every other unknown key; the list is
 * here so a test can prove each named one bounces.
 */
export const FORBIDDEN_PUSH_REQUEST_FIELDS = [
  ...FORBIDDEN_CANDIDATE_REQUEST_FIELDS,
  // Quiet hours and routine stay on the device (§15.3).
  'quietHours',
  'quietStart',
  'quietEnd',
  'schedule',
  'timezone',
  'timeZone',
  'utcOffset',
  'wakeAt',
  'wakeWindows',
  // What the alert would be about.
  'keywords',
  'topics',
  'infoSubscriptions',
  'title',
  'body',
  // Who is asking comes from the session, never the body.
  'userId',
] as const;

/** `PUT /v1/push/device` — register this device, or refresh its registration. */
export const PushDeviceRegisterInputSchema = v.strictObject({
  token: ExpoPushTokenSchema,
  /** Registering is the opt-in, so it defaults on. */
  wakeEnabled: v.optional(v.boolean(), true),
});

/** `PUT /v1/push/device/wake` — the switch, without re-registering. */
export const PushWakeToggleInputSchema = v.strictObject({
  token: ExpoPushTokenSchema,
  enabled: v.boolean(),
});

/** `POST /v1/push/device/unregister` — logout, account switch. */
export const PushDeviceUnregisterInputSchema = v.strictObject({
  token: ExpoPushTokenSchema,
});

/** Answer to register and to the wake switch. */
export const PushDeviceResponseSchema = v.object({
  /**
   * Echoed in every wake this registration receives. Keep it with the local
   * profile; a wake carrying any other generation is from a previous owner of
   * this token (logout, account switch) and must be dropped unsynced.
   */
  generation: v.string(),
  wakeEnabled: v.boolean(),
});

export const PushUnregisterResponseSchema = v.object({
  /** False when this account had no such registration — unregister is idempotent. */
  removed: v.boolean(),
});

/**
 * The entire `data` of a wake push. Nothing else rides along: no title, no body,
 * no cup, no post. `v.object` rather than strict because Expo may add its own
 * bookkeeping keys on delivery; what the server sends is pinned by the API
 * tests, not by the client's parser.
 */
export const PushWakeDataSchema = v.object({
  kind: v.literal('wake'),
  generation: v.string(),
});

export const ErrorResponseSchema = v.object({
  error: v.object({
    code: v.string(),
    message: v.string(),
  }),
});

export type Author = v.InferOutput<typeof AuthorSchema>;
export type RemoteOrigin = v.InferOutput<typeof RemoteOriginSchema>;
export type PostImage = v.InferOutput<typeof PostImageSchema>;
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
export type CandidateLane = v.InferOutput<typeof CandidateLaneSchema>;
export type CandidateCursor = v.InferOutput<typeof CandidateCursorSchema>;
export type CandidateCursorInput = v.InferOutput<typeof CandidateCursorInputSchema>;
export type CandidateNeed = v.InferOutput<typeof CandidateNeedSchema>;
export type CandidateRequest = v.InferOutput<typeof CandidateRequestSchema>;
export type DeliveryReason = v.InferOutput<typeof DeliveryReasonSchema>;
export type Candidate = v.InferOutput<typeof CandidateSchema>;
export type CandidateExhaustion = v.InferOutput<typeof CandidateExhaustionSchema>;
export type CandidateCoverage = v.InferOutput<typeof CandidateCoverageSchema>;
export type CandidateInvalidations = v.InferOutput<typeof CandidateInvalidationsSchema>;
export type CandidateResponse = v.InferOutput<typeof CandidateResponseSchema>;
export type Session = v.InferOutput<typeof SessionSchema>;
export type ViolentModeInput = v.InferOutput<typeof ViolentModeInputSchema>;
export type ViolentModeResponse = v.InferOutput<typeof ViolentModeResponseSchema>;
export type SessionToken = v.InferOutput<typeof SessionTokenSchema>;
export type SourceProblem = v.InferOutput<typeof SourceProblemSchema>;
export type SourceProbeResponse = v.InferOutput<typeof SourceProbeResponseSchema>;
export type SourceSummary = v.InferOutput<typeof SourceSummarySchema>;
export type SubscriptionsResponse = v.InferOutput<typeof SubscriptionsResponseSchema>;
export type SourcePostsResponse = v.InferOutput<typeof SourcePostsResponseSchema>;
export type SubscribeInput = v.InferOutput<typeof SubscribeInputSchema>;
export type SubscribeResponse = v.InferOutput<typeof SubscribeResponseSchema>;
export type LinkedAccount = v.InferOutput<typeof LinkedAccountSchema>;
export type LinkedAccountsResponse = v.InferOutput<typeof LinkedAccountsResponseSchema>;
export type StartLinkInput = v.InferOutput<typeof StartLinkInputSchema>;
export type StartLinkResponse = v.InferOutput<typeof StartLinkResponseSchema>;
export type CompleteLinkInput = v.InferOutput<typeof CompleteLinkInputSchema>;
export type CrossPostResult = v.InferOutput<typeof CrossPostResultSchema>;
export type DirectoryServer = v.InferOutput<typeof DirectoryServerSchema>;
export type DirectoryResponse = v.InferOutput<typeof DirectoryResponseSchema>;
export type AiQuota = v.InferOutput<typeof AiQuotaSchema>;
export type SubscriptionState = v.InferOutput<typeof SubscriptionStateSchema>;
export type SubscriptionRefreshResponse = v.InferOutput<typeof SubscriptionRefreshResponseSchema>;
export type SoftenResponse = v.InferOutput<typeof SoftenResponseSchema>;
export type PushDeviceRegisterInput = v.InferOutput<typeof PushDeviceRegisterInputSchema>;
export type PushWakeToggleInput = v.InferOutput<typeof PushWakeToggleInputSchema>;
export type PushDeviceUnregisterInput = v.InferOutput<typeof PushDeviceUnregisterInputSchema>;
export type PushDeviceResponse = v.InferOutput<typeof PushDeviceResponseSchema>;
export type PushUnregisterResponse = v.InferOutput<typeof PushUnregisterResponseSchema>;
export type PushWakeData = v.InferOutput<typeof PushWakeDataSchema>;
export type ErrorResponse = v.InferOutput<typeof ErrorResponseSchema>;
