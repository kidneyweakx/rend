import { describe, expect, test } from "bun:test";
import { createDefaultCup, SCORING_VERSION, type Cup } from "@repo/core";
import type { DeliveryReason, Post } from "@repo/core";
import type { ReservoirEntry } from "../algorithm/types";
import type {
  EmbeddingInput,
  EmbeddingModelState,
  EmbeddingOutcome,
  PostEmbeddingInput,
} from "../ml/types";
import type { EmbeddingAdapter } from "../ml/embedding-adapter";
import {
  runLocalPipeline,
  type LocalFallbackReason,
  type LocalPipelineOptions,
} from "./local-pipeline";

const NOW = 1_800_000_000_000;
const MODEL_VERSION = "fake-model-v1";

function post(id: string, overrides: Partial<Post> = {}): Post {
  return {
    id,
    author: { id: `author-${id}`, handle: `@${id}@example.social` },
    text: `貼文 ${id}`,
    originalText: null,
    category: "soft_daily",
    heat: { score: 0.1, level: "calm", signals: [] },
    softenedBy: "none",
    createdAt: NOW,
    reactions: { sip: 0, melt: 0, drift: 0 },
    viewerReaction: null,
    topics: [],
    remote: null,
    images: [],
    raw: false,
    hidden: false,
    ...overrides,
  };
}

function entry(
  item: Post,
  deliveryReasons: DeliveryReason[] = [
    {
      kind: "following",
      label: "@friend@example.social",
    },
  ],
): ReservoirEntry {
  return { post: item, deliveryReasons, receivedAt: NOW + 1_000 };
}

function cup(overrides: Partial<Cup> = {}): Cup {
  return {
    ...createDefaultCup({ id: "cup-1", name: "日常杯", now: NOW }),
    ...overrides,
  };
}

function semanticTopping(id = "coffee") {
  return {
    id,
    kind: "semantic" as const,
    label: "咖啡",
    strength: "normal" as const,
    target: "咖啡",
    createdBy: "user" as const,
  };
}

function outcome(
  embedding: number[],
  modelVersion = MODEL_VERSION,
): EmbeddingOutcome {
  return {
    embedding: new Float32Array(embedding),
    kind: "embedding",
    modelVersion,
  };
}

type FakeAdapter = Pick<
  EmbeddingAdapter,
  "getState" | "embedPosts" | "embedBatch"
>;

function readyAdapter(
  options: {
    posts?: (
      posts: readonly PostEmbeddingInput[],
    ) => Promise<EmbeddingOutcome[]>;
    rules?: (inputs: readonly EmbeddingInput[]) => Promise<EmbeddingOutcome[]>;
    state?: () => EmbeddingModelState;
  } = {},
): FakeAdapter {
  return {
    getState:
      options.state ?? (() => ({ kind: "ready", modelVersion: MODEL_VERSION })),
    embedPosts:
      options.posts ?? (async (posts) => posts.map(() => outcome([1, 0]))),
    embedBatch:
      options.rules ?? (async (inputs) => inputs.map(() => outcome([1, 0]))),
  };
}

function run(
  entries: ReservoirEntry[],
  selectedCup: Cup,
  options: Omit<LocalPipelineOptions, "now"> = {},
) {
  return runLocalPipeline(entries, selectedCup, { now: NOW, ...options });
}

describe("runLocalPipeline", () => {
  test("uses an honest rules fallback when the embedding adapter is absent", async () => {
    const semanticAvoid = {
      id: "avoid-politics",
      kind: "semantic" as const,
      target: "選舉",
      createdAt: NOW,
    };

    const result = await run(
      [entry(post("plain"))],
      cup({ toppings: [semanticTopping()] }),
      { avoids: [semanticAvoid] },
    );

    expect(result.ranked.map((item) => item.id)).toEqual(["plain"]);
    expect(result.semanticActive).toBe(false);
    expect(result.modelVersion).toBeNull();
    expect(result.scoringVersion).toBe(SCORING_VERSION);
    expect(result.fallback).toEqual({
      kind: "rules",
      reason: "adapter_absent",
      state: null,
    });
    expect(result.suspendedSemanticAvoids.map((rule) => rule.id)).toEqual([
      "avoid-politics",
    ]);
  });

  test("keeps semantic scoring batch-complete and uses cosine ordering", async () => {
    const calls: string[] = [];
    const adapter = readyAdapter({
      posts: async (posts) => {
        calls.push(`posts:${posts.map((item) => item.postId).join(",")}`);
        return posts.map((item) =>
          item.postId === "near" ? outcome([1, 0]) : outcome([0, 1]),
        );
      },
      rules: async (inputs) => {
        calls.push(`rules:${inputs.map((item) => item.text).join(",")}`);
        return inputs.map(() => outcome([1, 0]));
      },
    });

    const result = await run(
      [
        entry(post("far", { createdAt: NOW - 60_000 })),
        entry(post("near", { createdAt: NOW - 120_000 })),
      ],
      cup({ toppings: [semanticTopping()] }),
      { embeddingAdapter: adapter },
    );

    expect(result.ranked.map((item) => item.id)).toEqual(["near", "far"]);
    expect(result.semanticActive).toBe(true);
    expect(result.modelVersion).toBe(MODEL_VERSION);
    expect(result.fallback).toEqual({ kind: "none" });
    expect(calls).toEqual(["posts:far,near", "rules:咖啡"]);
  });

  test("suspends a partial semantic batch instead of scoring only warm posts", async () => {
    const adapter = readyAdapter({
      posts: async () => [
        outcome([1, 0]),
        { kind: "rules_fallback", reason: "cache_error" },
      ],
      rules: async () => [outcome([1, 0])],
    });

    const result = await run(
      [
        entry(post("near", { createdAt: NOW - 120_000 })),
        entry(post("newer", { createdAt: NOW })),
      ],
      cup({ toppings: [semanticTopping()] }),
      { embeddingAdapter: adapter },
    );

    expect(result.ranked.map((item) => item.id)).toEqual(["newer", "near"]);
    expect(result.semanticActive).toBe(false);
    expect(result.modelVersion).toBeNull();
    expect(result.fallback).toEqual({
      kind: "rules",
      reason: "cache_error",
      state: { kind: "ready", modelVersion: MODEL_VERSION },
    });
  });

  test("lets core hard avoids win before ranking and reports the dropped post", async () => {
    const result = await run(
      [
        entry(
          post("avoided", {
            text: "這篇有垃圾關鍵字",
            heat: { score: 0, level: "calm", signals: [] },
          }),
        ),
        entry(
          post("kept", {
            text: "這篇很平靜",
            heat: { score: 0.4, level: "calm", signals: [] },
          }),
        ),
      ],
      cup(),
      {
        avoids: [
          {
            id: "avoid-trash",
            kind: "keyword",
            target: "垃圾",
            createdAt: NOW,
          },
        ],
      },
    );

    expect(result.ranked.map((item) => item.id)).toEqual(["kept"]);
    expect(result.dropped).toEqual([
      { postId: "avoided", reason: "keyword_avoid" },
    ]);
  });

  test("default-denies non-food posts during night snack mode", async () => {
    const result = await run(
      [
        entry(post("food", { category: "food_treaty" })),
        entry(post("daytime", { category: "soft_daily" })),
      ],
      cup(),
      { mode: "night_snack" },
    );

    expect(result.ranked.map((item) => item.id)).toEqual(["food"]);
    expect(result.dropped).toEqual([
      { postId: "daytime", reason: "night_snack" },
    ]);
  });

  test("uses the core stable tie-break rather than reservoir/server order", async () => {
    const entries = [
      entry(post("z", { createdAt: NOW })),
      entry(post("a", { createdAt: NOW })),
    ];

    const first = await run(entries, cup());
    const second = await run([...entries].reverse(), cup());

    expect(first.ranked.map((item) => item.id)).toEqual(["a", "z"]);
    expect(second.ranked.map((item) => item.id)).toEqual(["a", "z"]);
  });

  test("returns the original posts, including rendering bodies and reactions", async () => {
    const original = post("body", {
      text: "伺服器已降溫的內文",
      originalText: "作者原本寫的內文",
      reactions: { sip: 4, melt: 5, drift: 6 },
      viewerReaction: "melt",
    });

    const result = await run([entry(original)], cup());

    expect(result.ranked[0]).toBe(original);
    expect(result.ranked[0]).toEqual(original);
    expect(result.ranked[0]?.text).toBe("伺服器已降溫的內文");
    expect(result.ranked[0]?.originalText).toBe("作者原本寫的內文");
    expect(result.ranked[0]?.reactions).toEqual({ sip: 4, melt: 5, drift: 6 });
    expect(result.ranked[0]?.viewerReaction).toBe("melt");
  });

  test("does not require a model when the selected cup has no semantic rules", async () => {
    const result = await run([entry(post("rules-only"))], cup());

    expect(result.fallback).toEqual({ kind: "none" });
    expect(result.semanticActive).toBe(false);
    expect(result.ranked.map((item) => item.id)).toEqual(["rules-only"]);
  });

  const fallbackStates: ReadonlyArray<
    readonly [EmbeddingModelState, LocalFallbackReason]
  > = [
    [{ kind: "idle" }, "not_ready"],
    [{ kind: "loading" }, "not_ready"],
    [
      { kind: "artifact_missing", detail: "bundle_unreadable" },
      "artifact_missing",
    ],
    [
      {
        kind: "checksum_mismatch",
        actualSha256: "actual",
        expectedSha256: "expected",
        file: "model",
      },
      "checksum_mismatch",
    ],
    [
      {
        kind: "version_mismatch",
        actualModelVersion: "old",
        actualTokenizerVersion: "old",
        expectedModelVersion: MODEL_VERSION,
        expectedTokenizerVersion: "tokenizer-v1",
      },
      "version_mismatch",
    ],
    [{ kind: "inference_failed", reason: "oom" }, "oom"],
  ];

  test.each(fallbackStates)(
    "reports the exact non-ready model state as a rules fallback",
    async (state, reason) => {
      const result = await run(
        [entry(post("plain"))],
        cup({ toppings: [semanticTopping()] }),
        { embeddingAdapter: readyAdapter({ state: () => state }) },
      );

      expect(result.fallback).toEqual({ kind: "rules", reason, state });
      expect(result.semanticActive).toBe(false);
    },
  );
});

describe("device-fetched supply", () => {
  const remote = {
    objectId: "https://klog.example/users/a/statuses/1",
    handle: "@a@klog.example",
    host: "klog.example",
    url: "https://klog.example/@a/1",
  };

  test("one remote post reached twice is one card, the server's copy, with both reasons", async () => {
    const fromServer = post("p_server", { remote });
    const fromPhone = post("dev:abc", { remote });
    const result = await runLocalPipeline(
      [
        entry(fromPhone, [{ kind: "subscribed_source", sourceId: "tag:klog.example:x", via: "device" }]),
        entry(fromServer, [{ kind: "explore" }]),
      ],
      cup(),
      { now: NOW },
    );
    expect(result.ranked.map((item) => item.id)).toEqual(["p_server"]);
  });

  test("raw posts are dropped unless 暴力模式 is on", async () => {
    const raw = post("dev:raw", { raw: true, heat: { score: 0.9, level: "hot", signals: [] } });
    const off = await runLocalPipeline([entry(raw)], cup(), { now: NOW });
    expect(off.ranked).toEqual([]);
    expect(off.dropped).toEqual([{ postId: "dev:raw", reason: "raw" }]);

    const on = await runLocalPipeline([entry(raw)], cup(), { now: NOW, violentMode: true });
    expect(on.ranked.map((item) => item.id)).toEqual(["dev:raw"]);
  });
});
