// Client-owned ranking keeps the same no-engagement principle as the server
// ranker it replaced (`apps/api/src/rank/recommend.ts`, deleted in cups spec
// Phase 8 — the server ranks nothing now). Reactions, replies, dwell and
// viewability never enter this module's rankable shape.

import type {
  AvoidRule,
  IceLevel,
  SweetnessLevel,
  Topping,
  ToppingStrength,
} from "./cups";
import { countGraphemes, normalizeTarget } from "./cups";
import type { DeliveryReason, Post } from "./schemas";
import { POST_MAX_LENGTH } from "./schemas";
import type { PostCategory } from "./categories";

export const SCORING_VERSION = "client-ranker-v1";

/**
 * The reservoir covers 48 hours, so 24 hours leaves a window-edge post with
 * 25% freshness weight. The old server ranker's 6-hour half-life would leave
 * most of the reservoir as dead weight and prevent the whole window from
 * surfacing.
 */
export const FRESHNESS_HALF_LIFE_MS = 24 * 60 * 60 * 1000;

/**
 * This is the only post shape the ranker accepts. In particular, engagement
 * counts and observation data are absent rather than merely ignored.
 */
export interface RankableCandidate {
  id: string;
  text: string;
  category: PostCategory;
  heatScore: number;
  createdAt: number;
  authorId: string;
  topics: readonly string[];
  deliveryReasons: readonly DeliveryReason[];
  characterCount: number;
}

export type Similarity = (postId: string, toppingId: string) => number | null;

export interface RankRecipe {
  sweetness: SweetnessLevel;
  ice: IceLevel;
  toppings: readonly Topping[];
}

type IdCollection = ReadonlySet<string> | readonly string[];

export interface RankInput {
  candidates: readonly RankableCandidate[];
  recipe: RankRecipe;
  now: number;
  avoids?: readonly AvoidRule[];
  deletedPostIds?: IdCollection;
  blockedAuthorIds?: IdCollection;
  dismissedPostIds?: IdCollection;
  limit?: number;
  similarity?: Similarity;
  modelVersion?: string;
  /**
   * Cosine at or above which a `semantic` avoid rule excludes a post.
   *
   * Absent means **the semantic avoids are suspended**, and `hardFilter` says so
   * rather than approximating them (§7.3: 不能假裝已過濾).
   *
   * It has to be supplied, and it has to come from the loaded artifact's own
   * calibration, because an avoid is the one place a cosine stops being a
   * relative ordering and becomes a yes/no. §11.3 forbids treating a fixed
   * absolute threshold as cross-model truth — that is a rule about hard-coding
   * one *here*, where it would be applied to whatever model happens to be
   * loaded, not a claim that the decision can be made without one.
   *
   * The alternative that looks threshold-free — 「drop whichever candidate is
   * most similar to the rule」 — is worse than a wrong threshold. It drops
   * exactly one post per batch whether or not anything actually matches, and
   * which post it drops depends on who else happened to be in the batch. That
   * is a filter whose behaviour the user cannot predict and we cannot explain.
   */
  semanticAvoidThreshold?: number;
}

export type HardFilterReason =
  | "author_avoid"
  | "source_avoid"
  | "keyword_avoid"
  | "semantic_avoid"
  | "deleted"
  | "blocked"
  | "dismissed"
  | "explore_at_zero"
  | "night_snack"
  /** Uncooled 暴力模式 content, for a reader who does not have the mode on. */
  | "raw";

export interface HardFilterDrop {
  candidate: RankableCandidate;
  reason: HardFilterReason;
}

export interface HardFilterResult {
  candidates: RankableCandidate[];
  dropped: HardFilterDrop[];
  /**
   * Semantic avoids this batch could not evaluate — no model, no calibrated
   * threshold, or not every candidate had a reading.
   *
   * Returned rather than swallowed because §7.3 requires the settings screen to
   * mark them 暫停, and a screen cannot mark what it was never told. Nothing was
   * filtered on their behalf; keyword, author and source avoids still ran.
   */
  suspendedSemanticAvoids: AvoidRule[];
}

/**
 * Cosines for one batch, per semantic rule — a topping or an avoid.
 *
 * Availability is decided per `(rule, batch)` and deliberately never per post.
 * `similarity` is served from an embedding cache, so asking post by post would
 * mean a post that happens to have been embedded already competes against a
 * topping while its neighbour — identical in every way that matters — does not.
 * The ranking would then depend on cache warmth rather than on content, and it
 * would change under the reader between two scrolls with no new information.
 *
 * §16.1 already treats model readiness as a property of the screen
 * (「模型未 ready：rules fallback＋可見狀態」) rather than of individual cards.
 * This is that same rule one level down: a rule is either judged for everyone in
 * the batch, or judged for nobody and reported as unjudged.
 */
interface SemanticReadings {
  /** Rule id → candidate id → cosine. Present only when the whole batch read. */
  byRule: Map<string, Map<string, number>>;
  /** Rule ids no reading could be taken for. */
  unavailable: Set<string>;
}

function readSemantics(
  ruleIds: readonly string[],
  candidates: readonly RankableCandidate[],
  similarity: Similarity | undefined,
): SemanticReadings {
  const byRule = new Map<string, Map<string, number>>();
  const unavailable = new Set<string>();

  for (const ruleId of ruleIds) {
    if (!similarity || candidates.length === 0) {
      unavailable.add(ruleId);
      continue;
    }

    const readings = new Map<string, number>();
    let complete = true;
    for (const candidate of candidates) {
      const value = similarity(candidate.id, ruleId);
      if (value === null) {
        complete = false;
        break;
      }
      readings.set(candidate.id, value);
    }

    if (complete) byRule.set(ruleId, readings);
    else unavailable.add(ruleId);
  }

  return { byRule, unavailable };
}

function semanticToppingIds(recipe: RankRecipe): string[] {
  return recipe.toppings
    .filter((topping) => topping.kind === "semantic")
    .map((topping) => topping.id);
}

function hasId(collection: IdCollection | undefined, id: string): boolean {
  if (!collection) return false;
  return "has" in collection ? collection.has(id) : collection.includes(id);
}

function canonicalIdentity(value: string): string {
  return value.trim().normalize("NFKC");
}

function sourceIds(candidate: RankableCandidate): string[] {
  return candidate.deliveryReasons.flatMap((reason) =>
    reason.kind === "subscribed_source" ? [reason.sourceId] : [],
  );
}

function hasDeliveryReason(
  candidate: RankableCandidate,
  kind: DeliveryReason["kind"],
): boolean {
  return candidate.deliveryReasons.some((reason) => reason.kind === kind);
}

function isPureExplore(candidate: RankableCandidate): boolean {
  return (
    candidate.deliveryReasons.length > 0 &&
    candidate.deliveryReasons.every((reason) => reason.kind === "explore")
  );
}

function hasKeyword(candidate: RankableCandidate, target: string): boolean {
  const normalized = normalizeTarget(target);
  if (!normalized) return false;
  return (
    normalizeTarget(candidate.text).includes(normalized) ||
    candidate.topics.some((topic) =>
      normalizeTarget(topic).includes(normalized),
    )
  );
}

/** Apply policy before any score can make a candidate attractive again. */
export function hardFilter(
  candidates: readonly RankableCandidate[],
  input: RankInput,
): HardFilterResult {
  const kept: RankableCandidate[] = [];
  const dropped: HardFilterDrop[] = [];
  const avoids = input.avoids ?? [];
  const authorAvoids = avoids.filter((avoid) => avoid.kind === "author");
  const sourceAvoids = avoids.filter((avoid) => avoid.kind === "source");
  const keywordAvoids = avoids.filter((avoid) => avoid.kind === "keyword");
  const semanticAvoids = avoids.filter(
    (avoid): avoid is AvoidRule & { kind: "semantic" } =>
      avoid.kind === "semantic",
  );

  const threshold = input.semanticAvoidThreshold;
  const avoidReadings =
    threshold === undefined
      ? {
          byRule: new Map(),
          unavailable: new Set(semanticAvoids.map((a) => a.id)),
        }
      : readSemantics(
          semanticAvoids.map((avoid) => avoid.id),
          candidates,
          input.similarity,
        );
  const suspendedSemanticAvoids = semanticAvoids.filter((avoid) =>
    avoidReadings.unavailable.has(avoid.id),
  );

  for (const candidate of candidates) {
    const authorAvoid = authorAvoids.find(
      (avoid) =>
        canonicalIdentity(avoid.target) ===
        canonicalIdentity(candidate.authorId),
    );
    if (authorAvoid) {
      dropped.push({ candidate, reason: "author_avoid" });
      continue;
    }

    const candidateSources = sourceIds(candidate);
    const sourceAvoid = sourceAvoids.find((avoid) =>
      candidateSources.some(
        (sourceId) =>
          canonicalIdentity(sourceId) === canonicalIdentity(avoid.target),
      ),
    );
    if (sourceAvoid) {
      dropped.push({ candidate, reason: "source_avoid" });
      continue;
    }

    if (keywordAvoids.some((avoid) => hasKeyword(candidate, avoid.target))) {
      dropped.push({ candidate, reason: "keyword_avoid" });
      continue;
    }

    if (
      threshold !== undefined &&
      semanticAvoids.some((avoid) => {
        const cosine = avoidReadings.byRule.get(avoid.id)?.get(candidate.id);
        return cosine !== undefined && cosine >= threshold;
      })
    ) {
      dropped.push({ candidate, reason: "semantic_avoid" });
      continue;
    }

    if (hasId(input.deletedPostIds, candidate.id)) {
      dropped.push({ candidate, reason: "deleted" });
      continue;
    }
    if (hasId(input.blockedAuthorIds, candidate.authorId)) {
      dropped.push({ candidate, reason: "blocked" });
      continue;
    }
    if (hasId(input.dismissedPostIds, candidate.id)) {
      dropped.push({ candidate, reason: "dismissed" });
      continue;
    }
    if (input.recipe.sweetness === 0 && isPureExplore(candidate)) {
      dropped.push({ candidate, reason: "explore_at_zero" });
      continue;
    }

    kept.push(candidate);
  }

  return { candidates: kept, dropped, suspendedSemanticAvoids };
}

const STRENGTH_WEIGHT: Record<ToppingStrength, number> = {
  light: 0.5,
  normal: 1,
  extra: 1.5,
};

const ICE_PENALTY_WEIGHT: Record<IceLevel, number> = {
  extra: 0.35,
  normal: 0.2,
  less: 0.1,
  none: 0,
};

/**
 * Where 「短」 stops — the `short_text` / `long_text` boundary, and the point the
 * ice penalty starts charging from.
 *
 * A tuned constant covered by `SCORING_VERSION`, not a fact about reading: it is
 * a bit over a third of `POST_MAX_LENGTH`, roughly where a card stops being one
 * glance. §8.3 is explicit that ice measures 「可由文字長度量出的篇幅」 and
 * nothing else — this number must never grow into a judgement about how serious
 * a post is.
 */
const SHORT_TEXT_MAX_GRAPHEMES = 160;

/**
 * The rest of the range, so the penalty reaches full strength at exactly the
 * longest post anyone can write here rather than at an arbitrary length that
 * would leave the top of the scale unreachable.
 */
const LENGTH_PENALTY_SPAN = POST_MAX_LENGTH - SHORT_TEXT_MAX_GRAPHEMES;

export interface ScoreContributions {
  freshness: number;
  softness: number;
  exploreAffinity: number;
  toppingMatches: number;
  personAndFormatToppings: number;
  lengthPenalty: number;
}

export interface SemanticMatchContribution {
  toppingId: string;
  cosine: number;
  contribution: number;
}

export interface ScoreDetails {
  score: number;
  contributions: ScoreContributions;
  semanticMatches: SemanticMatchContribution[];
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function freshness(candidate: RankableCandidate, now: number): number {
  const age = Math.max(0, now - candidate.createdAt);
  return Math.pow(0.5, age / FRESHNESS_HALF_LIFE_MS);
}

function semanticToppingContribution(
  candidate: RankableCandidate,
  topping: Topping & { kind: "semantic" },
  input: RankInput,
  readings: SemanticReadings,
): { value: number; match: SemanticMatchContribution | null } {
  const rawSimilarity =
    readings.byRule.get(topping.id)?.get(candidate.id) ?? null;
  const strength = STRENGTH_WEIGHT[topping.strength];
  const expansion = 0.5 + input.recipe.sweetness / 200;

  if (rawSimilarity !== null) {
    // This affine mapping preserves cosine ordering while keeping a negative
    // cosine from becoming a reward; it is not a readiness threshold.
    const relativeValue = clamp01((rawSimilarity + 1) / 2);
    const contribution = relativeValue * strength * expansion;
    return {
      value: contribution,
      match: { toppingId: topping.id, cosine: rawSimilarity, contribution },
    };
  }

  // Semantic toppings are explicitly suspended when the model is unavailable
  // or the batch is incomplete. Exact text/topic matching belongs to keyword
  // rules; silently using it here would make the plan-B fallback look semantic.
  return { value: 0, match: null };
}

function formatMatches(candidate: RankableCandidate, target: string): boolean {
  if (target === "short_text")
    return candidate.characterCount <= SHORT_TEXT_MAX_GRAPHEMES;
  if (target === "long_text")
    return candidate.characterCount > SHORT_TEXT_MAX_GRAPHEMES;
  return /\p{Extended_Pictographic}/u.test(candidate.text);
}

function personAndFormatToppings(
  candidate: RankableCandidate,
  recipe: RankRecipe,
): number {
  return recipe.toppings.reduce((total, topping) => {
    const matches =
      (topping.kind === "person" &&
        canonicalIdentity(topping.target) ===
          canonicalIdentity(candidate.authorId)) ||
      (topping.kind === "format" && formatMatches(candidate, topping.target));
    return matches ? total + STRENGTH_WEIGHT[topping.strength] * 0.35 : total;
  }, 0);
}

function lengthPenalty(candidate: RankableCandidate, ice: IceLevel): number {
  const excess =
    Math.max(0, candidate.characterCount - SHORT_TEXT_MAX_GRAPHEMES) /
    LENGTH_PENALTY_SPAN;
  return Math.min(1, excess) * ICE_PENALTY_WEIGHT[ice];
}

/**
 * `readings` is optional so a single-candidate caller (a diagnostics card) works
 * without ceremony, but `rankCup` passes the batch's readings in — scoring a
 * post against a different availability decision from the one that ordered the
 * feed would make the card explain a ranking that never happened.
 */
export function scoreCandidateDetails(
  candidate: RankableCandidate,
  input: RankInput,
  readings: SemanticReadings = readSemantics(
    semanticToppingIds(input.recipe),
    input.candidates,
    input.similarity,
  ),
): ScoreDetails {
  const semanticToppings = input.recipe.toppings.filter(
    (topping): topping is Topping & { kind: "semantic" } =>
      topping.kind === "semantic",
  );
  const semantic = semanticToppings.map((topping) =>
    semanticToppingContribution(candidate, topping, input, readings),
  );
  const toppingMatches = semantic.reduce(
    (total, item) => total + item.value,
    0,
  );
  const contributions: ScoreContributions = {
    freshness: freshness(candidate, input.now),
    softness: 1 - clamp01(candidate.heatScore),
    exploreAffinity: hasDeliveryReason(candidate, "explore")
      ? input.recipe.sweetness / 100
      : 0,
    toppingMatches,
    personAndFormatToppings: personAndFormatToppings(candidate, input.recipe),
    lengthPenalty: lengthPenalty(candidate, input.recipe.ice),
  };
  const score =
    contributions.freshness +
    contributions.softness +
    contributions.exploreAffinity +
    contributions.toppingMatches +
    contributions.personAndFormatToppings -
    contributions.lengthPenalty;

  return {
    score,
    contributions,
    semanticMatches: semantic.flatMap((item) =>
      item.match ? [item.match] : [],
    ),
  };
}

export function scoreCandidate(
  candidate: RankableCandidate,
  input: RankInput,
): number {
  return scoreCandidateDetails(candidate, input).score;
}

export interface ScoredCandidate {
  candidate: RankableCandidate;
  details: ScoreDetails;
}

function sameDeliverySource(
  left: RankableCandidate,
  right: RankableCandidate,
): boolean {
  const leftSources = new Set(
    left.deliveryReasons.map((reason) =>
      reason.kind === "following"
        ? `following:${reason.label}`
        : reason.kind === "subscribed_source"
          ? `source:${reason.sourceId}`
          : "explore",
    ),
  );
  return right.deliveryReasons.some((reason) => {
    const key =
      reason.kind === "following"
        ? `following:${reason.label}`
        : reason.kind === "subscribed_source"
          ? `source:${reason.sourceId}`
          : "explore";
    return leftSources.has(key);
  });
}

function compareScored(left: ScoredCandidate, right: ScoredCandidate): number {
  return (
    right.details.score - left.details.score ||
    right.candidate.createdAt - left.candidate.createdAt ||
    left.candidate.id.localeCompare(right.candidate.id)
  );
}

/**
 * Greedy diversity with a narrow relaxation ladder. Source diversity is the
 * first thing to yield, then category, then author; hard eligibility was
 * already settled and is never part of this fallback.
 */
export function arrange(
  sorted: readonly ScoredCandidate[],
  limit: number = sorted.length,
): ScoredCandidate[] {
  const remaining = [...sorted];
  const arranged: ScoredCandidate[] = [];
  let authorRun = 0;
  let categoryRun = 0;
  let sourceRun = 0;

  while (remaining.length > 0 && arranged.length < Math.max(0, limit)) {
    const last = arranged.at(-1)?.candidate;
    const fits = (
      entry: ScoredCandidate,
      constraints: { author: boolean; category: boolean; source: boolean },
    ) => {
      if (!last) return true;
      if (
        constraints.author &&
        entry.candidate.authorId === last.authorId &&
        authorRun >= 1
      )
        return false;
      if (
        constraints.category &&
        entry.candidate.category === last.category &&
        categoryRun >= 2
      )
        return false;
      if (
        constraints.source &&
        sameDeliverySource(entry.candidate, last) &&
        sourceRun >= 2
      )
        return false;
      return true;
    };

    const constraintLevels = [
      { author: true, category: true, source: true },
      { author: true, category: true, source: false },
      { author: true, category: false, source: false },
      { author: false, category: false, source: false },
    ] as const;
    let selectedIndex = -1;
    for (const constraints of constraintLevels) {
      const candidateIndex = remaining.findIndex((entry) =>
        fits(entry, constraints),
      );
      if (candidateIndex >= 0) {
        selectedIndex = candidateIndex;
        break;
      }
    }
    if (selectedIndex < 0) selectedIndex = 0;
    const [next] = remaining.splice(selectedIndex, 1);
    if (!next) break;

    const previous = arranged.at(-1)?.candidate;
    authorRun =
      previous && previous.authorId === next.candidate.authorId
        ? authorRun + 1
        : 1;
    categoryRun =
      previous && previous.category === next.candidate.category
        ? categoryRun + 1
        : 1;
    sourceRun =
      previous && sameDeliverySource(previous, next.candidate)
        ? sourceRun + 1
        : 1;
    arranged.push(next);
  }

  return arranged;
}

export function toRankable(
  post: Post,
  deliveryReasons: readonly DeliveryReason[],
): RankableCandidate {
  // Reactions remain available to the card, but this projection drops them
  // before the ranker can see them. No later stage may recover that signal.
  return {
    id: post.id,
    text: post.text,
    category: post.category,
    heatScore: post.heat.score,
    createdAt: post.createdAt,
    authorId: post.author.id,
    topics: [...post.topics],
    deliveryReasons: deliveryReasons.map((reason) => ({ ...reason })),
    characterCount: countGraphemes(post.text),
  };
}

export interface RankResult {
  ranked: RankableCandidate[];
  /** Every candidate policy removed, with the reason, for local debugging. */
  dropped: HardFilterDrop[];
  /** §7.3 — the screen has to be able to say these did not run. */
  suspendedSemanticAvoids: AvoidRule[];
  /**
   * True when at least one semantic topping was scored from a real cosine.
   *
   * The feed reads this to decide between 「語意命中」 and the rules-only
   * vocabulary (§12.3 plan B, §14.2). It is a property of the batch, not of any
   * one card — see `SemanticReadings`.
   */
  semanticActive: boolean;
}

/** Filter, score, tie-break, and arrange without ever reintroducing a drop. */
export function rankCupDetailed(input: RankInput): RankResult {
  const filtered = hardFilter(input.candidates, input);
  // Read once for the whole batch, then score every candidate against the same
  // reading — otherwise availability could differ between two posts in one feed.
  const readings = readSemantics(
    semanticToppingIds(input.recipe),
    input.candidates,
    input.similarity,
  );
  const sorted = filtered.candidates
    .map((candidate): ScoredCandidate => ({
      candidate,
      details: scoreCandidateDetails(candidate, input, readings),
    }))
    .sort(compareScored);

  return {
    ranked: arrange(sorted, input.limit).map((entry) => entry.candidate),
    dropped: filtered.dropped,
    suspendedSemanticAvoids: filtered.suspendedSemanticAvoids,
    semanticActive: readings.byRule.size > 0,
  };
}

export function rankCup(input: RankInput): RankableCandidate[] {
  return rankCupDetailed(input).ranked;
}

interface ExplanationBase {
  candidateId: string;
  deliveryReasons: readonly DeliveryReason[];
  score: number;
  contributions: ScoreContributions;
  scoringVersion: string;
}

export type RulesExplanation = ExplanationBase & { kind: "rules" };

export type SemanticExplanation = ExplanationBase & {
  kind: "semantic";
  cosines: { toppingId: string; value: number }[];
  modelVersion?: string;
};

export type RankingExplanation = RulesExplanation | SemanticExplanation;

export function explainRanked(
  candidate: RankableCandidate,
  input: RankInput,
): RankingExplanation {
  const details = scoreCandidateDetails(candidate, input);
  const base = {
    candidateId: candidate.id,
    deliveryReasons: candidate.deliveryReasons,
    score: details.score,
    contributions: details.contributions,
    scoringVersion: SCORING_VERSION,
  };
  if (details.semanticMatches.length === 0) return { kind: "rules", ...base };

  return {
    kind: "semantic",
    ...base,
    cosines: details.semanticMatches.map(({ toppingId, cosine }) => ({
      toppingId,
      value: cosine,
    })),
    ...(input.modelVersion ? { modelVersion: input.modelVersion } : {}),
  };
}
