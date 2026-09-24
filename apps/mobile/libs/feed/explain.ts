// 「為什麼看到這篇」 (§14.1, §14.2) — the per-post diagnostic, as data.
//
// Built from the **same** `RankInput` object the feed was ordered with, in the
// same pass. A diagnostic recomputed later — another `now`, another batch,
// another model state — would explain a ranking that never happened, which is
// rule 8 with extra steps. So `runLocalPipeline` builds these while it still
// holds the batch, for the posts it actually returns, and nothing re-derives
// them afterwards.
//
// Two honesty rules shape the output:
//
// - **No absolute cosine thresholds** (§11.3). 「很符合」 is not "cosine above
//   0.6", which would mean something different under every model. It is where
//   this post sits among the batch it was ranked against — a relative statement,
//   and the UI says so.
// - **Rules fallback never says 語意** (§12.3 plan B, §14.2). A semantic topping
//   the batch could not read is `suspended`, not `weak`: "we did not look" and
//   "we looked and it did not match" are different sentences.

import {
  explainRanked,
  scoreCandidateDetails,
  type Cup,
  type DeliveryReason,
  type RankableCandidate,
  type RankInput,
  type ScoreContributions,
  type Topping,
} from "@repo/core";

/** Below this many candidates a percentile is noise, so none is claimed. */
export const MIN_COMPARABLE_BATCH = 5;

/** Top tenth of the batch. Relative, and labelled as relative on screen. */
export const STRONG_PERCENTILE = 0.9;
/** Top third of the batch. */
export const SOME_PERCENTILE = 2 / 3;

export type SemanticStanding = "strong" | "some" | "weak" | "uncompared";

export type ToppingExplanation =
  | {
      kind: "semantic";
      toppingId: string;
      label: string;
      status: "read";
      standing: SemanticStanding;
      cosine: number;
      /** Share of the batch this post's cosine is above, 0–1. */
      percentile: number;
      contribution: number;
    }
  | {
      kind: "semantic";
      toppingId: string;
      label: string;
      /** The batch could not be read for this topping — no model, or incomplete. */
      status: "suspended";
    }
  | {
      kind: "person" | "format";
      toppingId: string;
      label: string;
      status: "match" | "no_match";
      contribution: number;
    };

export interface PostExplanation {
  postId: string;
  cupId: string;
  cupRevision: number;
  /** `semantic` only when at least one real cosine contributed (core's own rule). */
  kind: "rules" | "semantic";
  score: number;
  contributions: ScoreContributions;
  deliveryReasons: DeliveryReason[];
  sweetness: Cup["sweetness"];
  ice: Cup["ice"];
  toppings: ToppingExplanation[];
  modelVersion: string | null;
  scoringVersion: string;
  /** Set when the batch ran on rules because the model could not. */
  fallbackReason: string | null;
  /** The `now` the feed was ranked with. */
  rankedAt: number;
}

export interface ExplainMeta {
  cup: Cup;
  fallbackReason: string | null;
  modelVersion: string | null;
}

/**
 * Explain `targets`, which must be candidates of `input`.
 *
 * Batch cosines per semantic topping are read once and sorted, so each post's
 * percentile is a binary search rather than another pass. `input.similarity`
 * is expected to be memoised by the caller (the pipeline does) — core's
 * `explainRanked` reads the batch again per post, by design.
 */
export function explainBatch(
  input: RankInput,
  targets: readonly RankableCandidate[],
  meta: ExplainMeta,
): Map<string, PostExplanation> {
  const semantic = input.recipe.toppings.filter(
    (topping) => topping.kind === "semantic",
  );
  const batchCosines = new Map<string, number[]>();
  for (const topping of semantic) {
    const values = readBatch(input, topping.id);
    if (values) batchCosines.set(topping.id, values.sort((a, b) => a - b));
  }

  const explanations = new Map<string, PostExplanation>();
  for (const candidate of targets) {
    const ranked = explainRanked(candidate, input);
    const cosines = new Map(
      ranked.kind === "semantic"
        ? ranked.cosines.map(({ toppingId, value }) => [toppingId, value])
        : [],
    );

    const toppings = input.recipe.toppings.map((topping) =>
      explainTopping(candidate, topping, input, cosines, batchCosines),
    );

    explanations.set(candidate.id, {
      postId: candidate.id,
      cupId: meta.cup.id,
      cupRevision: meta.cup.revision,
      kind: ranked.kind,
      score: ranked.score,
      contributions: ranked.contributions,
      deliveryReasons: candidate.deliveryReasons.map((reason) => ({
        ...reason,
      })),
      sweetness: input.recipe.sweetness,
      ice: input.recipe.ice,
      toppings,
      modelVersion: ranked.kind === "semantic" ? meta.modelVersion : null,
      scoringVersion: ranked.scoringVersion,
      fallbackReason: meta.fallbackReason,
      rankedAt: input.now,
    });
  }
  return explanations;
}

function explainTopping(
  candidate: RankableCandidate,
  topping: Topping,
  input: RankInput,
  cosines: ReadonlyMap<string, number>,
  batchCosines: ReadonlyMap<string, number[]>,
): ToppingExplanation {
  // The per-topping share comes from core's own scorer with a one-topping
  // recipe, so the matching rules (identity, format bounds, strength weights)
  // are core's rather than a second copy of them here.
  const alone = scoreCandidateDetails(candidate, {
    ...input,
    recipe: { ...input.recipe, toppings: [topping] },
  }).contributions;

  if (topping.kind !== "semantic") {
    const contribution = alone.personAndFormatToppings;
    return {
      kind: topping.kind,
      toppingId: topping.id,
      label: topping.label,
      status: contribution > 0 ? "match" : "no_match",
      contribution,
    };
  }

  const cosine = cosines.get(topping.id);
  const batch = batchCosines.get(topping.id);
  if (cosine === undefined || !batch) {
    return {
      kind: "semantic",
      toppingId: topping.id,
      label: topping.label,
      status: "suspended",
    };
  }

  const percentile = percentileOf(batch, cosine);
  return {
    kind: "semantic",
    toppingId: topping.id,
    label: topping.label,
    status: "read",
    standing: standingFor(batch.length, percentile),
    cosine,
    percentile,
    contribution: alone.toppingMatches,
  };
}

/** Cosines for the whole batch, or `null` if any reading is missing (core's rule). */
function readBatch(input: RankInput, toppingId: string): number[] | null {
  if (!input.similarity || input.candidates.length === 0) return null;
  const values: number[] = [];
  for (const candidate of input.candidates) {
    const value = input.similarity(candidate.id, toppingId);
    if (value === null) return null;
    values.push(value);
  }
  return values;
}

/**
 * Share of the *other* batch members strictly below `value`.
 *
 * The post itself is in the batch, so dividing by `n - 1` makes the top post
 * 1.0 rather than `(n - 1) / n`.
 */
export function percentileOf(sortedAscending: readonly number[], value: number): number {
  if (sortedAscending.length <= 1) return 1;
  let low = 0;
  let high = sortedAscending.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sortedAscending[middle] ?? 0) < value) low = middle + 1;
    else high = middle;
  }
  return low / (sortedAscending.length - 1);
}

export function standingFor(
  batchSize: number,
  percentile: number,
): SemanticStanding {
  if (batchSize < MIN_COMPARABLE_BATCH) return "uncompared";
  if (percentile >= STRONG_PERCENTILE) return "strong";
  if (percentile >= SOME_PERCENTILE) return "some";
  return "weak";
}

/**
 * The toppings 「少一點」 can offer to step down for this post: the ones that
 * actually pushed it up. A semantic topping only counts when it read the post as
 * relatively close — every semantic topping contributes *something* to every
 * post, and offering to weaken all of them for every post would make the button
 * mean nothing.
 */
export function toppingsThatLifted(
  explanation: PostExplanation,
): ToppingExplanation[] {
  return explanation.toppings.filter((topping) => {
    if (topping.kind !== "semantic") return topping.status === "match";
    return (
      topping.status === "read" &&
      (topping.standing === "strong" || topping.standing === "some")
    );
  });
}
