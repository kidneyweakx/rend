import type {
  ArtifactProvider,
  EmbeddingArtifactManifest,
  EmbeddingCache,
  EmbeddingInput,
  EmbeddingModelRuntime,
  EmbeddingModelSession,
  EmbeddingModelState,
  EmbeddingOutcome,
  PostEmbeddingInput,
  ReadyEmbeddingArtifactManifest,
  RuleEmbeddingCache,
  RuleEmbeddingInput,
  RulesFallbackReason,
  Tokenizer,
  TokenizerProvider,
} from "./types";

export interface EmbeddingAdapterOptions {
  artifactProvider: ArtifactProvider;
  cache: EmbeddingCache;
  chunkSize?: number;
  manifest: EmbeddingArtifactManifest;
  runtime: EmbeddingModelRuntime;
  ruleCache?: RuleEmbeddingCache;
  tokenizer: Tokenizer | TokenizerProvider;
  yieldToHost?: () => Promise<void>;
}

type StateListener = (state: EmbeddingModelState) => void;

interface OwnedPostComputation {
  key: string;
  post: PostEmbeddingInput;
  promise: Promise<EmbeddingOutcome>;
  resolve: (outcome: EmbeddingOutcome) => void;
}

interface OwnedRuleComputation {
  key: string;
  promise: Promise<EmbeddingOutcome>;
  resolve: (outcome: EmbeddingOutcome) => void;
  rule: RuleEmbeddingInput;
}

const DEFAULT_CHUNK_SIZE = 8;

function inferenceFailureReason(error: unknown): "oom" | "throw" {
  const message = error instanceof Error ? error.message : String(error);
  return /out[ -]?of[ -]?memory|\boom\b|allocat(?:e|ion).*fail/i.test(message)
    ? "oom"
    : "throw";
}

function fallbackReason(state: EmbeddingModelState): RulesFallbackReason {
  switch (state.kind) {
    case "artifact_missing":
      return "artifact_missing";
    case "checksum_mismatch":
      return "checksum_mismatch";
    case "version_mismatch":
      return "version_mismatch";
    case "inference_failed":
      return state.reason;
    default:
      return "not_ready";
  }
}

function validateEmbedding(embedding: Float32Array, dimension: number): void {
  if (embedding.length !== dimension) {
    throw new Error(
      `Model returned embedding dimension ${embedding.length}; expected ${dimension}`,
    );
  }
  for (const value of embedding) {
    if (!Number.isFinite(value))
      throw new Error("Model returned a non-finite embedding value");
  }
}

export class EmbeddingAdapter {
  readonly #artifactProvider: ArtifactProvider;
  readonly #cache: EmbeddingCache;
  readonly #chunkSize: number;
  readonly #listeners = new Set<StateListener>();
  readonly #manifest: EmbeddingArtifactManifest;
  readonly #postInFlight = new Map<string, Promise<EmbeddingOutcome>>();
  readonly #ruleCache: RuleEmbeddingCache | null;
  readonly #ruleInFlight = new Map<string, Promise<EmbeddingOutcome>>();
  readonly #runtime: EmbeddingModelRuntime;
  #tokenizer: Tokenizer | null;
  readonly #tokenizerContract: Tokenizer | TokenizerProvider;
  readonly #yieldToHost: () => Promise<void>;
  #initializePromise: Promise<EmbeddingModelState> | null = null;
  #session: EmbeddingModelSession | null = null;
  #state: EmbeddingModelState = { kind: "idle" };

  constructor(options: EmbeddingAdapterOptions) {
    const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
    if (!Number.isInteger(chunkSize) || chunkSize < 1) {
      throw new Error("Embedding chunkSize must be a positive integer");
    }
    this.#artifactProvider = options.artifactProvider;
    this.#cache = options.cache;
    this.#chunkSize = chunkSize;
    this.#manifest = options.manifest;
    this.#runtime = options.runtime;
    this.#ruleCache = options.ruleCache ?? null;
    this.#tokenizer =
      "encodeBatch" in options.tokenizer ? options.tokenizer : null;
    this.#tokenizerContract = options.tokenizer;
    this.#yieldToHost =
      options.yieldToHost ??
      (() => new Promise((resolve) => setTimeout(resolve, 0)));
  }

  getState(): EmbeddingModelState {
    return this.#state;
  }

  subscribe(listener: StateListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  initialize(): Promise<EmbeddingModelState> {
    if (this.#state.kind === "ready") return Promise.resolve(this.#state);
    if (this.#initializePromise) return this.#initializePromise;
    const initialization = this.#initialize();
    this.#initializePromise = initialization;
    void initialization.then(
      (state) => {
        if (
          this.#initializePromise === initialization &&
          (state.kind === "artifact_missing" ||
            state.kind === "inference_failed")
        ) {
          this.#initializePromise = null;
        }
      },
      () => {
        if (this.#initializePromise === initialization) {
          this.#initializePromise = null;
        }
      },
    );
    return initialization;
  }

  async embed(input: EmbeddingInput): Promise<EmbeddingOutcome> {
    const outcomes = await this.embedBatch([input]);
    return outcomes[0] ?? { kind: "rules_fallback", reason: "not_ready" };
  }

  async embedBatch(
    inputs: readonly EmbeddingInput[],
  ): Promise<EmbeddingOutcome[]> {
    if (inputs.length === 0) return [];
    if (
      this.#state.kind !== "ready" ||
      this.#session === null ||
      this.#tokenizer === null
    ) {
      const reason = fallbackReason(this.#state);
      return inputs.map(() => ({ kind: "rules_fallback", reason }));
    }

    const outcomes: EmbeddingOutcome[] = [];
    for (let offset = 0; offset < inputs.length; offset += this.#chunkSize) {
      if (offset > 0) await this.#yieldToHost();
      if (
        this.#state.kind !== "ready" ||
        this.#session === null ||
        this.#tokenizer === null
      ) {
        const reason = fallbackReason(this.#state);
        outcomes.push(
          ...inputs
            .slice(offset)
            .map(() => ({ kind: "rules_fallback" as const, reason })),
        );
        break;
      }

      const chunk = inputs.slice(offset, offset + this.#chunkSize);
      try {
        // Tokenization is bounded by the small chunk; ORT's async native session performs inference
        // away from the JS/UI thread. Yielding between chunks keeps scroll work schedulable.
        const tokenized = this.#tokenizer.encodeBatch(chunk);
        const embeddings = await this.#session.run(tokenized);
        if (embeddings.length !== chunk.length) {
          throw new Error(
            `Model returned ${embeddings.length} rows for a ${chunk.length}-row batch`,
          );
        }
        for (const embedding of embeddings) {
          validateEmbedding(embedding, this.#manifest.model.embeddingDimension);
          outcomes.push({
            embedding,
            kind: "embedding",
            modelVersion: this.#manifest.model.version,
          });
        }
      } catch (error) {
        const reason = inferenceFailureReason(error);
        this.#setState({ kind: "inference_failed", reason });
        outcomes.push(
          ...inputs
            .slice(offset)
            .map(() => ({ kind: "rules_fallback" as const, reason })),
        );
        break;
      }
    }
    return outcomes;
  }

  embedPost(post: PostEmbeddingInput): Promise<EmbeddingOutcome> {
    return this.embedPosts([post]).then(
      (outcomes) =>
        outcomes[0] ?? { kind: "rules_fallback", reason: "not_ready" },
    );
  }

  embedPosts(
    posts: readonly PostEmbeddingInput[],
  ): Promise<EmbeddingOutcome[]> {
    const owned: OwnedPostComputation[] = [];
    const computations = posts.map((post) => {
      const key = `${this.#manifest.model.version}:${post.postId}`;
      const existing = this.#postInFlight.get(key);
      if (existing) return existing;

      let resolve!: (outcome: EmbeddingOutcome) => void;
      const promise = new Promise<EmbeddingOutcome>((complete) => {
        resolve = complete;
      });
      this.#postInFlight.set(key, promise);
      owned.push({ key, post, promise, resolve });
      return promise;
    });

    if (owned.length > 0) void this.#resolvePostComputations(owned);
    return Promise.all(computations);
  }

  /**
   * Embed user-owned topping/avoid rules with a persistent, text-aware cache.
   * The text is part of the cache identity so replacing a target under an
   * existing rule id cannot reuse a vector from the previous target.
   */
  embedRules(rules: readonly RuleEmbeddingInput[]): Promise<EmbeddingOutcome[]> {
    if (rules.length === 0) return Promise.resolve([]);
    if (!this.#ruleCache) {
      return this.embedBatch(
        rules.map(({ text }) => ({ role: "query" as const, text })),
      );
    }

    const owned: OwnedRuleComputation[] = [];
    const computations = rules.map((rule) => {
      const key = `${this.#manifest.model.version}\u0000${rule.ruleId}\u0000${rule.text}`;
      const existing = this.#ruleInFlight.get(key);
      if (existing) return existing;

      let resolve!: (outcome: EmbeddingOutcome) => void;
      const promise = new Promise<EmbeddingOutcome>((complete) => {
        resolve = complete;
      });
      this.#ruleInFlight.set(key, promise);
      owned.push({ key, promise, resolve, rule });
      return promise;
    });

    if (owned.length > 0) void this.#resolveRuleComputations(owned);
    return Promise.all(computations);
  }

  async release(): Promise<void> {
    // Initialization can be in flight when a screen unmounts. Wait for it so
    // a session created by the late completion is released as well; otherwise
    // a draft edit could leave an ORT session alive after its preview went
    // away.
    await this.#initializePromise?.catch(() => undefined);
    const session = this.#session;
    this.#session = null;
    if (session) await session.release();
    this.#initializePromise = null;
    this.#setState({ kind: "idle" });
  }

  async #resolvePostComputations(
    computations: readonly OwnedPostComputation[],
  ): Promise<void> {
    const uncached: OwnedPostComputation[] = [];
    try {
      for (const computation of computations) {
        try {
          const cached = await this.#cache.get(
            computation.post.postId,
            this.#manifest.model.version,
          );
          if (cached) {
            validateEmbedding(cached, this.#manifest.model.embeddingDimension);
            computation.resolve({
              embedding: cached,
              kind: "embedding",
              modelVersion: this.#manifest.model.version,
            });
          } else {
            uncached.push(computation);
          }
        } catch {
          computation.resolve({
            kind: "rules_fallback",
            reason: "cache_error",
          });
        }
      }

      const outcomes = await this.embedBatch(
        uncached.map(({ post }) => ({ role: "document", text: post.text })),
      );
      for (let index = 0; index < uncached.length; index += 1) {
        const computation = uncached[index];
        const outcome = outcomes[index];
        if (!computation) continue;
        if (!outcome || outcome.kind !== "embedding") {
          computation.resolve(
            outcome ?? { kind: "rules_fallback", reason: "not_ready" },
          );
          continue;
        }

        try {
          const stored = await this.#cache.put(
            computation.post.postId,
            this.#manifest.model.version,
            outcome.embedding,
          );
          validateEmbedding(stored, this.#manifest.model.embeddingDimension);
          computation.resolve({ ...outcome, embedding: stored });
        } catch {
          computation.resolve({
            kind: "rules_fallback",
            reason: "cache_error",
          });
        }
      }
    } catch {
      for (const computation of computations) {
        computation.resolve({ kind: "rules_fallback", reason: "throw" });
      }
    } finally {
      for (const computation of computations) {
        if (this.#postInFlight.get(computation.key) === computation.promise) {
          this.#postInFlight.delete(computation.key);
        }
      }
    }
  }

  async #resolveRuleComputations(
    computations: readonly OwnedRuleComputation[],
  ): Promise<void> {
    const cache = this.#ruleCache;
    if (!cache) return;

    const uncached: OwnedRuleComputation[] = [];
    try {
      for (const computation of computations) {
        try {
          const cached = await cache.getRule(
            computation.rule.ruleId,
            computation.rule.text,
            this.#manifest.model.version,
          );
          if (cached) {
            validateEmbedding(cached, this.#manifest.model.embeddingDimension);
            computation.resolve({
              embedding: cached,
              kind: "embedding",
              modelVersion: this.#manifest.model.version,
            });
          } else {
            uncached.push(computation);
          }
        } catch {
          computation.resolve({
            kind: "rules_fallback",
            reason: "cache_error",
          });
        }
      }

      const outcomes = await this.embedBatch(
        uncached.map(({ rule }) => ({ role: "query", text: rule.text })),
      );
      for (let index = 0; index < uncached.length; index += 1) {
        const computation = uncached[index];
        const outcome = outcomes[index];
        if (!computation) continue;
        if (!outcome || outcome.kind !== "embedding") {
          computation.resolve(
            outcome ?? { kind: "rules_fallback", reason: "not_ready" },
          );
          continue;
        }

        try {
          const stored = await cache.putRule(
            computation.rule.ruleId,
            computation.rule.text,
            this.#manifest.model.version,
            outcome.embedding,
          );
          validateEmbedding(stored, this.#manifest.model.embeddingDimension);
          computation.resolve({ ...outcome, embedding: stored });
        } catch {
          computation.resolve({
            kind: "rules_fallback",
            reason: "cache_error",
          });
        }
      }
    } catch {
      for (const computation of computations) {
        computation.resolve({ kind: "rules_fallback", reason: "throw" });
      }
    } finally {
      for (const computation of computations) {
        if (this.#ruleInFlight.get(computation.key) === computation.promise) {
          this.#ruleInFlight.delete(computation.key);
        }
      }
    }
  }

  async #initialize(): Promise<EmbeddingModelState> {
    if (this.#manifest.buildStatus !== "ready") {
      const state = {
        kind: "artifact_missing",
        detail: "manifest_unbuilt",
      } as const;
      this.#setState(state);
      return state;
    }

    const manifest: ReadyEmbeddingArtifactManifest = this.#manifest;
    if (
      this.#tokenizerContract.modelVersion !== manifest.model.version ||
      this.#tokenizerContract.version !== manifest.tokenizer.version ||
      manifest.tokenizer.modelVersion !== manifest.model.version
    ) {
      try {
        await this.#cache.clearModelVersion(manifest.model.version);
      } finally {
        const state = {
          actualModelVersion: this.#tokenizerContract.modelVersion,
          actualTokenizerVersion: this.#tokenizerContract.version,
          expectedModelVersion: manifest.model.version,
          expectedTokenizerVersion: manifest.tokenizer.version,
          kind: "version_mismatch",
        } as const;
        this.#setState(state);
        return state;
      }
    }

    this.#setState({ kind: "loading" });
    let prepared: Awaited<ReturnType<ArtifactProvider["prepare"]>>;
    try {
      prepared = await this.#artifactProvider.prepare(manifest);
    } catch {
      const state = {
        detail: "bundle_unreadable",
        kind: "artifact_missing",
      } as const;
      this.#setState(state);
      return state;
    }
    if (prepared.kind !== "ready") {
      this.#setState(prepared);
      return prepared;
    }

    if ("load" in this.#tokenizerContract) {
      try {
        this.#tokenizer = await this.#tokenizerContract.load(prepared.files);
      } catch {
        const state = {
          detail: "bundle_unreadable",
          kind: "artifact_missing",
        } as const;
        this.#setState(state);
        return state;
      }
    }
    if (
      this.#tokenizer === null ||
      this.#tokenizer.modelVersion !== manifest.model.version ||
      this.#tokenizer.version !== manifest.tokenizer.version
    ) {
      try {
        await this.#cache.clearModelVersion(manifest.model.version);
      } finally {
        const state = {
          actualModelVersion: this.#tokenizer?.modelVersion ?? "",
          actualTokenizerVersion: this.#tokenizer?.version ?? "",
          expectedModelVersion: manifest.model.version,
          expectedTokenizerVersion: manifest.tokenizer.version,
          kind: "version_mismatch",
        } as const;
        this.#setState(state);
        return state;
      }
    }

    try {
      this.#session = await this.#runtime.createSession(
        prepared.files.model.path,
      );
      const state = {
        kind: "ready",
        modelVersion: manifest.model.version,
      } as const;
      this.#setState(state);
      return state;
    } catch (error) {
      const state = {
        kind: "inference_failed",
        reason: inferenceFailureReason(error),
      } as const;
      this.#setState(state);
      return state;
    }
  }

  #setState(state: EmbeddingModelState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener(state);
  }
}

/** Relative ordering primitive only. No model-independent cutoff is defined here. */
export function cosineSimilarity(
  left: Float32Array,
  right: Float32Array,
): number {
  if (left.length !== right.length)
    throw new Error("Cosine inputs must have equal dimensions");
  let dot = 0;
  let leftSquared = 0;
  let rightSquared = 0;
  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    dot += leftValue * rightValue;
    leftSquared += leftValue * leftValue;
    rightSquared += rightValue * rightValue;
  }
  if (leftSquared === 0 || rightSquared === 0) {
    throw new Error("Cosine similarity is undefined for a zero vector");
  }
  return dot / Math.sqrt(leftSquared * rightSquared);
}
