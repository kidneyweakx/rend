import { describe, expect, test } from "bun:test";
import { EmbeddingAdapter, cosineSimilarity } from "./embedding-adapter";
import type {
  ArtifactProvider,
  EmbeddingCache,
  EmbeddingModelRuntime,
  EmbeddingModelSession,
  RuleEmbeddingCache,
  TokenizedBatch,
  Tokenizer,
} from "./types";
import { readyManifest } from "./test-helpers";

function createTokenizer(overrides: Partial<Tokenizer> = {}): Tokenizer {
  return {
    modelVersion: readyManifest.model.version,
    version: readyManifest.tokenizer.version,
    encodeBatch(inputs) {
      const ids = inputs.map((input) => input.text.length);
      return {
        attentionMask: ids.map(() => 1),
        batchSize: ids.length,
        inputIds: ids,
        sequenceLength: 1,
        tokenTypeIds: ids.map(() => 0),
      };
    },
    ...overrides,
  };
}

function createCache(): EmbeddingCache & RuleEmbeddingCache & { writes: string[] } {
  const values = new Map<string, Float32Array>();
  const writes: string[] = [];
  return {
    writes,
    async get(postId, modelVersion) {
      return values.get(`${modelVersion}:${postId}`) ?? null;
    },
    async put(postId, modelVersion, embedding) {
      const key = `${modelVersion}:${postId}`;
      if (!values.has(key)) {
        values.set(key, embedding);
        writes.push(key);
      }
      return values.get(key) ?? embedding;
    },
    async getRule(ruleId, text, modelVersion) {
      return values.get(`${modelVersion}:rule:${ruleId}:${text}`) ?? null;
    },
    async putRule(ruleId, text, modelVersion, embedding) {
      const key = `${modelVersion}:rule:${ruleId}:${text}`;
      if (!values.has(key)) {
        values.set(key, embedding);
        writes.push(key);
      }
      return values.get(key) ?? embedding;
    },
    async clearModelVersion(modelVersion) {
      for (const key of values.keys()) {
        if (key.startsWith(`${modelVersion}:`)) values.delete(key);
      }
    },
  };
}

function createHarness(options?: {
  artifactProvider?: ArtifactProvider;
  run?: (batch: TokenizedBatch) => Promise<readonly Float32Array[]>;
  tokenizer?: Tokenizer;
  chunkSize?: number;
}) {
  let createCount = 0;
  let releaseCount = 0;
  let runCount = 0;
  let yieldCount = 0;
  const session: EmbeddingModelSession = {
    async run(batch) {
      runCount += 1;
      return (
        options?.run?.(batch) ??
        Promise.resolve(
          Array.from(
            { length: batch.batchSize },
            (_, index) => new Float32Array([batch.inputIds[index] ?? 0, 1]),
          ),
        )
      );
    },
    async release() {
      releaseCount += 1;
    },
  };
  const runtime: EmbeddingModelRuntime = {
    async createSession() {
      createCount += 1;
      return session;
    },
  };
  const artifactProvider: ArtifactProvider = options?.artifactProvider ?? {
    async prepare() {
      return {
        kind: "ready",
        files: {
          model: { byteSize: 10, path: "/persistent/model.onnx" },
          tokenizerConfig: {
            byteSize: 2,
            path: "/persistent/tokenizer_config.json",
          },
          vocabulary: { byteSize: 3, path: "/persistent/vocab.txt" },
        },
      };
    },
  };
  const cache = createCache();
  const adapter = new EmbeddingAdapter({
    artifactProvider,
    cache,
    ruleCache: cache,
    chunkSize: options?.chunkSize ?? 2,
    manifest: readyManifest,
    runtime,
    tokenizer: options?.tokenizer ?? createTokenizer(),
    yieldToHost: async () => {
      yieldCount += 1;
    },
  });

  return {
    adapter,
    cache,
    counts: {
      get creates() {
        return createCount;
      },
      get releases() {
        return releaseCount;
      },
      get runs() {
        return runCount;
      },
      get yields() {
        return yieldCount;
      },
    },
  };
}

describe("EmbeddingAdapter", () => {
  test("does no model work until initialization is explicitly requested after first paint", () => {
    const harness = createHarness();

    expect(harness.adapter.getState()).toEqual({ kind: "idle" });
    expect(harness.counts.creates).toBe(0);
  });

  test("release waits for in-flight initialization and closes its late session", async () => {
    let finishPrepare!: () => void;
    const preparing = new Promise<void>((resolve) => {
      finishPrepare = resolve;
    });
    const harness = createHarness({
      artifactProvider: {
        async prepare() {
          await preparing;
          return {
            kind: "ready",
            files: {
              model: { byteSize: 10, path: "/persistent/model.onnx" },
              tokenizerConfig: {
                byteSize: 2,
                path: "/persistent/tokenizer_config.json",
              },
              vocabulary: { byteSize: 3, path: "/persistent/vocab.txt" },
            },
          };
        },
      },
    });

    const initializing = harness.adapter.initialize();
    const releasing = harness.adapter.release();
    await Promise.resolve();
    expect(harness.counts.creates).toBe(0);

    finishPrepare();
    await Promise.all([initializing, releasing]);

    expect(harness.counts.creates).toBe(1);
    expect(harness.counts.releases).toBe(1);
    expect(harness.adapter.getState()).toEqual({ kind: "idle" });
  });

  test("surfaces an unreadable bundled artifact without creating a session", async () => {
    const harness = createHarness({
      artifactProvider: {
        async prepare() {
          return { kind: "artifact_missing", detail: "bundle_unreadable" };
        },
      },
    });

    expect(await harness.adapter.initialize()).toEqual({
      kind: "artifact_missing",
      detail: "bundle_unreadable",
    });
    expect(harness.counts.creates).toBe(0);
  });

  test("retries initialization after a transient artifact read failure", async () => {
    let attempts = 0;
    const harness = createHarness({
      artifactProvider: {
        async prepare() {
          attempts += 1;
          if (attempts === 1) {
            return { kind: "artifact_missing", detail: "bundle_unreadable" };
          }
          return {
            kind: "ready",
            files: {
              model: { byteSize: 10, path: "/persistent/model.onnx" },
              tokenizerConfig: {
                byteSize: 2,
                path: "/persistent/tokenizer_config.json",
              },
              vocabulary: { byteSize: 3, path: "/persistent/vocab.txt" },
            },
          };
        },
      },
    });

    expect(await harness.adapter.initialize()).toEqual({
      kind: "artifact_missing",
      detail: "bundle_unreadable",
    });
    expect(await harness.adapter.initialize()).toEqual({
      kind: "ready",
      modelVersion: readyManifest.model.version,
    });
    expect(attempts).toBe(2);
    expect(harness.counts.creates).toBe(1);
  });

  test("maps artifact preparation throws and checksum failures to explicit fallback states", async () => {
    const thrown = createHarness({
      artifactProvider: {
        async prepare() {
          throw new Error("file system unavailable");
        },
      },
    });
    expect(await thrown.adapter.initialize()).toEqual({
      detail: "bundle_unreadable",
      kind: "artifact_missing",
    });

    const mismatch = createHarness({
      artifactProvider: {
        async prepare() {
          return {
            actualSha256: "a".repeat(64),
            expectedSha256: "b".repeat(64),
            file: "model",
            kind: "checksum_mismatch",
          };
        },
      },
    });
    expect(await mismatch.adapter.initialize()).toEqual({
      actualSha256: "a".repeat(64),
      expectedSha256: "b".repeat(64),
      file: "model",
      kind: "checksum_mismatch",
    });
    expect(mismatch.counts.creates).toBe(0);
  });

  test("fails closed and clears matching caches on tokenizer/model version mismatch", async () => {
    const cache = createCache();
    const cleared: string[] = [];
    cache.clearModelVersion = async (version) => {
      cleared.push(version);
    };
    const tokenizer = createTokenizer({ modelVersion: "different-model" });
    const harness = createHarness({ tokenizer });
    // Exercise the public behavior with the observing cache.
    const adapter = new EmbeddingAdapter({
      artifactProvider: {
        async prepare() {
          throw new Error(
            "artifact preparation must not run for a version mismatch",
          );
        },
      },
      cache,
      manifest: readyManifest,
      runtime: {
        async createSession() {
          throw new Error(
            "session creation must not run for a version mismatch",
          );
        },
      },
      tokenizer,
    });

    expect(await adapter.initialize()).toEqual({
      actualModelVersion: "different-model",
      actualTokenizerVersion: readyManifest.tokenizer.version,
      expectedModelVersion: readyManifest.model.version,
      expectedTokenizerVersion: readyManifest.tokenizer.version,
      kind: "version_mismatch",
    });
    expect(cleared).toEqual([readyManifest.model.version]);
    expect(harness.counts.creates).toBe(0);
  });

  test("computes a post once per model version, including concurrent callers", async () => {
    const harness = createHarness();
    await harness.adapter.initialize();

    const [first, second] = await Promise.all([
      harness.adapter.embedPost({ postId: "post-1", text: "台灣" }),
      harness.adapter.embedPost({ postId: "post-1", text: "台灣" }),
    ]);
    const third = await harness.adapter.embedPost({
      postId: "post-1",
      text: "台灣",
    });

    expect(first.kind).toBe("embedding");
    expect(second.kind).toBe("embedding");
    expect(third.kind).toBe("embedding");
    expect(harness.counts.runs).toBe(1);
    expect(harness.cache.writes).toEqual([
      `${readyManifest.model.version}:post-1`,
    ]);
  });

  test("chunks batch work and yields between chunks while preserving order", async () => {
    const harness = createHarness({ chunkSize: 2 });
    await harness.adapter.initialize();

    const outcomes = await harness.adapter.embedBatch([
      { role: "document", text: "a" },
      { role: "document", text: "bb" },
      { role: "document", text: "ccc" },
      { role: "document", text: "dddd" },
      { role: "document", text: "eeeee" },
    ]);

    expect(
      outcomes.map((outcome) =>
        outcome.kind === "embedding"
          ? Array.from(outcome.embedding)
          : outcome.kind,
      ),
    ).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 1],
      [5, 1],
    ]);
    expect(harness.counts.runs).toBe(3);
    expect(harness.counts.yields).toBe(2);
  });

  test("batches uncached post-id work instead of running one native call per post", async () => {
    const harness = createHarness({ chunkSize: 2 });
    await harness.adapter.initialize();

    const outcomes = await harness.adapter.embedPosts([
      { postId: "post-1", text: "a" },
      { postId: "post-2", text: "bb" },
      { postId: "post-3", text: "ccc" },
    ]);

    expect(outcomes.every((outcome) => outcome.kind === "embedding")).toBe(
      true,
    );
    expect(harness.counts.runs).toBe(2);
    expect(harness.counts.yields).toBe(1);
    expect(harness.cache.writes).toEqual([
      `${readyManifest.model.version}:post-1`,
      `${readyManifest.model.version}:post-2`,
      `${readyManifest.model.version}:post-3`,
    ]);
  });

  test("caches rule vectors by rule id and target text, including concurrent callers", async () => {
    const harness = createHarness();
    await harness.adapter.initialize();

    const input = { ruleId: "topping-coffee", text: "咖啡" };
    const [first, second] = await Promise.all([
      harness.adapter.embedRules([input]),
      harness.adapter.embedRules([input]),
    ]);
    const changed = await harness.adapter.embedRules([
      { ...input, text: "茶" },
    ]);

    expect(first[0]?.kind).toBe("embedding");
    expect(second[0]?.kind).toBe("embedding");
    expect(changed[0]?.kind).toBe("embedding");
    expect(harness.counts.runs).toBe(2);
    expect(harness.cache.writes).toEqual([
      `${readyManifest.model.version}:rule:topping-coffee:咖啡`,
      `${readyManifest.model.version}:rule:topping-coffee:茶`,
    ]);
  });

  test("opens a per-session circuit breaker after inference throws or OOMs", async () => {
    const harness = createHarness({
      async run() {
        throw new Error("ORT allocation failed: out of memory");
      },
    });
    await harness.adapter.initialize();

    const first = await harness.adapter.embed({
      role: "document",
      text: "first",
    });
    const second = await harness.adapter.embed({
      role: "document",
      text: "second",
    });

    expect(first).toEqual({ kind: "rules_fallback", reason: "oom" });
    expect(second).toEqual({ kind: "rules_fallback", reason: "oom" });
    expect(harness.adapter.getState()).toEqual({
      kind: "inference_failed",
      reason: "oom",
    });
    expect(harness.counts.runs).toBe(1);
  });
});

describe("cosineSimilarity", () => {
  test("supports relative ordering without embedding an absolute threshold", () => {
    const query = new Float32Array([1, 0]);
    const closer = cosineSimilarity(query, new Float32Array([0.9, 0.1]));
    const farther = cosineSimilarity(query, new Float32Array([0.1, 0.9]));

    expect(closer).toBeGreaterThan(farther);
  });

  test("rejects dimension mismatches and zero vectors instead of inventing a score", () => {
    expect(() =>
      cosineSimilarity(new Float32Array([1]), new Float32Array([1, 2])),
    ).toThrow();
    expect(() =>
      cosineSimilarity(new Float32Array([0, 0]), new Float32Array([1, 0])),
    ).toThrow();
  });
});
