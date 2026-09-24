import {
  allowedCategoriesAt,
  rankCupDetailed,
  SCORING_VERSION,
  toRankable,
  type AvoidRule,
  type Cup,
  type FeedMode,
  type HardFilterReason,
  type Post,
  type RankInput,
  type Similarity,
} from "@repo/core";
import type { ReservoirEntry } from "../algorithm/types";
import { explainBatch, type PostExplanation } from "./explain";
import { isDeviceFetchedPost } from "../fediverse/device-fetch";
import {
  cosineSimilarity,
  type EmbeddingAdapter,
} from "../ml/embedding-adapter";
import type {
  EmbeddingModelState,
  EmbeddingOutcome,
  PostEmbeddingInput,
  RuleEmbeddingInput,
  RulesFallbackReason,
} from "../ml/types";

export type LocalFallbackReason = "adapter_absent" | RulesFallbackReason;

export type LocalPipelineFallback =
  | { kind: "none" }
  | {
      kind: "rules";
      reason: LocalFallbackReason;
      state: EmbeddingModelState | null;
    };

export interface LocalDroppedDiagnostic {
  postId: string;
  reason: HardFilterReason;
}

export interface LocalPipelineOptions {
  mode?: FeedMode;
  now: number;
  avoids?: readonly AvoidRule[];
  blockedAuthorIds?: ReadonlySet<string> | readonly string[];
  deletedPostIds?: ReadonlySet<string> | readonly string[];
  dismissedPostIds?: ReadonlySet<string> | readonly string[];
  embeddingAdapter?: Pick<
    EmbeddingAdapter,
    "getState" | "embedPosts" | "embedBatch"
  > &
    Partial<Pick<EmbeddingAdapter, "embedRules">>;
  limit?: number;
  semanticAvoidThreshold?: number;
  /**
   * Build a 「為什麼看到這篇」 diagnostic for each returned post (§14.2).
   * Off by default: the cup preview never shows one, and it costs a pass.
   */
  explain?: boolean;
  /**
   * 暴力模式. Default-deny: without it a `raw` post is dropped here whatever
   * put it in the reservoir. The server already withholds raw posts from an
   * account without the mode; this is the same rule for the posts the phone
   * fetched itself, and a second lock for a mode someone just turned off.
   */
  violentMode?: boolean;
}

export interface LocalPipelineResult {
  ranked: Post[];
  dropped: LocalDroppedDiagnostic[];
  fallback: LocalPipelineFallback;
  modelVersion: string | null;
  scoringVersion: typeof SCORING_VERSION;
  semanticActive: boolean;
  suspendedSemanticAvoids: AvoidRule[];
  /** Keyed by post id, for returned posts only. Empty unless `explain` was set. */
  explanations: Map<string, PostExplanation>;
}

interface SemanticRuleInput {
  id: string;
  text: string;
}

interface SemanticStage {
  fallback: LocalPipelineFallback;
  modelVersion: string | null;
  similarity?: Similarity;
}

function fallbackReasonForState(
  state: EmbeddingModelState,
): RulesFallbackReason {
  switch (state.kind) {
    case "artifact_missing":
      return "artifact_missing";
    case "checksum_mismatch":
      return "checksum_mismatch";
    case "version_mismatch":
      return "version_mismatch";
    case "inference_failed":
      return state.reason;
    case "idle":
    case "loading":
    case "ready":
      return "not_ready";
  }
}

function readAdapterState(
  adapter: Pick<EmbeddingAdapter, "getState">,
): EmbeddingModelState | null {
  try {
    return adapter.getState();
  } catch {
    return null;
  }
}

function rulesFallback(
  reason: LocalFallbackReason,
  state: EmbeddingModelState | null,
): LocalPipelineFallback {
  return { kind: "rules", reason, state };
}

function firstFallbackReason(
  outcomes: readonly EmbeddingOutcome[],
): RulesFallbackReason | null {
  for (const outcome of outcomes) {
    if (outcome.kind === "rules_fallback") return outcome.reason;
  }
  return null;
}

function collectEmbeddings(
  ids: readonly string[],
  outcomes: readonly EmbeddingOutcome[],
  modelVersion: string,
): Map<string, Float32Array> | RulesFallbackReason {
  if (outcomes.length !== ids.length) return "throw";

  const embeddings = new Map<string, Float32Array>();
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    const outcome = outcomes[index];
    if (!id || !outcome) return "throw";
    if (outcome.kind === "rules_fallback") return outcome.reason;
    if (outcome.modelVersion !== modelVersion) return "version_mismatch";
    embeddings.set(id, outcome.embedding);
  }
  return embeddings;
}

async function readSemanticStage(
  entries: readonly ReservoirEntry[],
  rules: readonly SemanticRuleInput[],
  adapter: LocalPipelineOptions["embeddingAdapter"],
): Promise<SemanticStage> {
  if (rules.length === 0) {
    return { fallback: { kind: "none" }, modelVersion: null };
  }
  if (!adapter) {
    return {
      fallback: rulesFallback("adapter_absent", null),
      modelVersion: null,
    };
  }

  const initialState = readAdapterState(adapter);
  if (!initialState) {
    return {
      fallback: rulesFallback("throw", null),
      modelVersion: null,
    };
  }
  if (initialState.kind !== "ready") {
    return {
      fallback: rulesFallback(
        fallbackReasonForState(initialState),
        initialState,
      ),
      modelVersion: null,
    };
  }

  const postInputs: PostEmbeddingInput[] = entries.map(({ post }) => ({
    postId: post.id,
    text: post.text,
  }));
  let postOutcomes: EmbeddingOutcome[];
  try {
    postOutcomes = await adapter.embedPosts(postInputs);
  } catch {
    const state = readAdapterState(adapter);
    return {
      fallback: rulesFallback("throw", state),
      modelVersion: null,
    };
  }

  const postFailure = firstFallbackReason(postOutcomes);
  const postEmbeddings = postFailure
    ? postFailure
    : collectEmbeddings(
        postInputs.map(({ postId }) => postId),
        postOutcomes,
        initialState.modelVersion,
      );
  const stateAfterPosts = readAdapterState(adapter);
  if (stateAfterPosts?.kind !== "ready") {
    return {
      fallback: rulesFallback(
        postFailure ??
          (stateAfterPosts ? fallbackReasonForState(stateAfterPosts) : "throw"),
        stateAfterPosts,
      ),
      modelVersion: null,
    };
  }
  if (typeof postEmbeddings === "string") {
    return {
      fallback: rulesFallback(postEmbeddings, stateAfterPosts),
      modelVersion: null,
    };
  }

  const ruleInputs: RuleEmbeddingInput[] = rules.map(({ id, text }) => ({
    ruleId: id,
    text,
  }));
  let ruleOutcomes: EmbeddingOutcome[];
  try {
    ruleOutcomes = adapter.embedRules
      ? await adapter.embedRules(ruleInputs)
      : await adapter.embedBatch(
          ruleInputs.map(({ text }) => ({ role: "query", text })),
        );
  } catch {
    const state = readAdapterState(adapter);
    return {
      fallback: rulesFallback("throw", state),
      modelVersion: null,
    };
  }

  const ruleFailure = firstFallbackReason(ruleOutcomes);
  const ruleEmbeddings = ruleFailure
    ? ruleFailure
    : collectEmbeddings(
        rules.map(({ id }) => id),
        ruleOutcomes,
        initialState.modelVersion,
      );
  const finalState = readAdapterState(adapter);
  if (finalState?.kind !== "ready") {
    return {
      fallback: rulesFallback(
        ruleFailure ??
          (finalState ? fallbackReasonForState(finalState) : "throw"),
        finalState,
      ),
      modelVersion: null,
    };
  }
  if (typeof ruleEmbeddings === "string") {
    return {
      fallback: rulesFallback(ruleEmbeddings, finalState),
      modelVersion: null,
    };
  }

  // Memoised: core reads the whole batch per rule for avoids, again for
  // toppings, and the diagnostics read it once more per explained post. The
  // vectors do not change within one pipeline run, so neither does a cosine.
  const cosines = new Map<string, number | null>();
  const similarity: Similarity = (postId, ruleId) => {
    const key = `${ruleId}\u0000${postId}`;
    const cached = cosines.get(key);
    if (cached !== undefined) return cached;
    const postEmbedding = postEmbeddings.get(postId);
    const ruleEmbedding = ruleEmbeddings.get(ruleId);
    let value: number | null = null;
    if (postEmbedding && ruleEmbedding) {
      try {
        value = cosineSimilarity(postEmbedding, ruleEmbedding);
      } catch {
        // Core treats a null reading as an unavailable rule for the whole batch.
        value = null;
      }
    }
    cosines.set(key, value);
    return value;
  };

  return {
    fallback: { kind: "none" },
    modelVersion: finalState.modelVersion,
    similarity,
  };
}

function semanticRules(
  cup: Cup,
  avoids: readonly AvoidRule[],
): SemanticRuleInput[] {
  return [
    ...cup.toppings
      .filter((topping) => topping.kind === "semantic")
      .map((topping) => ({ id: topping.id, text: topping.target })),
    ...avoids
      .filter((avoid) => avoid.kind === "semantic")
      .map((avoid) => ({ id: avoid.id, text: avoid.target })),
  ];
}

function limited<T>(items: T[], limit: number | undefined): T[] {
  if (limit === undefined) return items;
  return items.slice(0, Math.max(0, Math.trunc(limit)));
}

/** Rank a reservoir batch locally without exposing rendering-only post fields to core. */
/**
 * One card per remote post, whichever way it arrived.
 *
 * The same Mastodon status can reach the reservoir twice — once down a server
 * lane and once through a source this phone reads itself — under two ids,
 * because the server and the phone each name their own copy. Keyed by the
 * canonical URL the author's server gave it. The server's copy wins: it is the
 * one that can be reacted to and reported. Every delivery reason is kept, so
 * the card still says all the ways it came.
 */
export function collapseRemoteDuplicates(
  entries: readonly ReservoirEntry[],
): ReservoirEntry[] {
  const byUrl = new Map<string, ReservoirEntry>();
  const result: ReservoirEntry[] = [];
  for (const entry of entries) {
    const url = entry.post.remote?.url;
    if (!url) {
      result.push(entry);
      continue;
    }
    const existing = byUrl.get(url);
    if (!existing) {
      const copy = { ...entry, deliveryReasons: [...entry.deliveryReasons] };
      byUrl.set(url, copy);
      result.push(copy);
      continue;
    }
    const preferIncoming =
      isDeviceFetchedPost(existing.post) && !isDeviceFetchedPost(entry.post);
    if (preferIncoming) existing.post = entry.post;
    existing.deliveryReasons.push(...entry.deliveryReasons);
  }
  return result;
}

export async function runLocalPipeline(
  entries: readonly ReservoirEntry[],
  cup: Cup,
  options: LocalPipelineOptions,
): Promise<LocalPipelineResult> {
  const avoids = options.avoids ?? [];
  const mode = options.mode ?? "normal";
  const allowedCategories = new Set(
    allowedCategoriesAt(mode === "night_snack"),
  );
  const modeDropped: LocalDroppedDiagnostic[] = [];
  const usableEntries = collapseRemoteDuplicates(entries).filter((entry) => {
    if (entry.post.raw && !options.violentMode) {
      modeDropped.push({ postId: entry.post.id, reason: "raw" });
      return false;
    }
    if (allowedCategories.has(entry.post.category)) return true;
    modeDropped.push({ postId: entry.post.id, reason: "night_snack" });
    return false;
  });
  const candidates = usableEntries.map(({ post, deliveryReasons }) =>
    toRankable(post, deliveryReasons),
  );
  const postsById = new Map<string, Post>();
  for (const entry of usableEntries) {
    if (!postsById.has(entry.post.id)) postsById.set(entry.post.id, entry.post);
  }

  const stage = await readSemanticStage(
    usableEntries,
    semanticRules(cup, avoids),
    options.embeddingAdapter,
  );
  const rankInput: RankInput = {
    candidates,
    recipe: {
      sweetness: cup.sweetness,
      ice: cup.ice,
      toppings: cup.toppings,
    },
    now: options.now,
    avoids,
    blockedAuthorIds: options.blockedAuthorIds,
    deletedPostIds: options.deletedPostIds,
    dismissedPostIds: options.dismissedPostIds,
    modelVersion: stage.modelVersion ?? undefined,
    semanticAvoidThreshold:
      stage.fallback.kind === "none"
        ? options.semanticAvoidThreshold
        : undefined,
    similarity: stage.similarity,
  };
  const ranked = rankCupDetailed(rankInput);

  const arrangedPosts = ranked.ranked.flatMap((candidate) => {
    const post = postsById.get(candidate.id);
    return post ? [post] : [];
  });
  const returned = limited(arrangedPosts, options.limit);

  let explanations = new Map<string, PostExplanation>();
  if (options.explain && returned.length > 0) {
    const returnedIds = new Set(returned.map((post) => post.id));
    explanations = explainBatch(
      rankInput,
      ranked.ranked.filter((candidate) => returnedIds.has(candidate.id)),
      {
        cup,
        fallbackReason:
          stage.fallback.kind === "rules" ? stage.fallback.reason : null,
        modelVersion: stage.modelVersion,
      },
    );
  }

  return {
    ranked: returned,
    dropped: [
      ...modeDropped,
      ...ranked.dropped.map(({ candidate, reason }) => ({
        postId: candidate.id,
        reason,
      })),
    ],
    fallback: stage.fallback,
    modelVersion: stage.modelVersion,
    scoringVersion: SCORING_VERSION,
    semanticActive: ranked.semanticActive,
    suspendedSemanticAvoids: ranked.suspendedSemanticAvoids,
    explanations,
  };
}
