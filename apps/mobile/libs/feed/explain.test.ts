// §14.2 / §18.1: diagnostics come from the ranking pass itself, semantic
// standing is relative to the batch, and the rules fallback never claims a
// semantic hit.

import { describe, expect, test } from "bun:test";
import { createDefaultCup, type Cup, type Post, type Topping } from "@repo/core";
import type { ReservoirEntry } from "../algorithm/types";
import { makePost } from "../algorithm/test-helpers";
import type { EmbeddingOutcome } from "../ml/types";
import { percentileOf, standingFor, toppingsThatLifted } from "./explain";
import { runLocalPipeline } from "./local-pipeline";

const NOW = 1_800_000_000_000;
const MODEL = "fake-model-v1";

function entry(post: Post): ReservoirEntry {
  return {
    deliveryReasons: [{ kind: "following", label: "@friend@example.social" }],
    post,
    receivedAt: NOW,
  };
}

function cup(toppings: Topping[]): Cup {
  return { ...createDefaultCup({ id: "cup_daily", name: "日常杯", now: NOW }), toppings };
}

const coffee: Topping = {
  createdBy: "user",
  id: "coffee",
  kind: "semantic",
  label: "咖啡",
  strength: "normal",
  target: "咖啡",
};

const catPerson: Topping = {
  createdBy: "user",
  id: "cat",
  kind: "person",
  label: "貓",
  strength: "extra",
  target: "u_cat",
};

function outcome(vector: number[]): EmbeddingOutcome {
  return { embedding: new Float32Array(vector), kind: "embedding", modelVersion: MODEL };
}

/** Post `i` sits at angle i: higher index, closer to the topping vector [1, 0]. */
function adapter(count: number) {
  return {
    embedBatch: async (inputs: readonly unknown[]) => inputs.map(() => outcome([1, 0])),
    embedPosts: async (posts: readonly { postId: string }[]) =>
      posts.map(({ postId }) => {
        const index = Number(postId.split("_")[1]);
        const angle = ((count - index) / count) * (Math.PI / 2);
        return outcome([Math.cos(angle), Math.sin(angle)]);
      }),
    getState: () => ({ kind: "ready" as const, modelVersion: MODEL }),
  };
}

describe("per-post diagnostics", () => {
  test("rank the post against its own batch, not an absolute cosine", async () => {
    const count = 10;
    const entries = Array.from({ length: count }, (_, index) =>
      entry(makePost({ createdAt: NOW, id: `p_${index + 1}` })),
    );

    const result = await runLocalPipeline(entries, cup([coffee]), {
      embeddingAdapter: adapter(count),
      explain: true,
      now: NOW,
    });

    const best = result.explanations.get("p_10");
    const worst = result.explanations.get("p_1");
    expect(best?.kind).toBe("semantic");
    expect(best?.modelVersion).toBe(MODEL);
    expect(best?.toppings[0]).toMatchObject({ standing: "strong", status: "read" });
    expect(worst?.toppings[0]).toMatchObject({ standing: "weak", status: "read" });
    // Explanations exist exactly for the posts returned.
    expect([...result.explanations.keys()].sort()).toEqual(
      result.ranked.map((post) => post.id).sort(),
    );
  });

  test("rules fallback marks semantic toppings suspended and never semantic", async () => {
    const result = await runLocalPipeline(
      [entry(makePost({ author: { handle: "貓", id: "u_cat" }, id: "p_1" }))],
      cup([coffee, catPerson]),
      { explain: true, now: NOW },
    );

    const explanation = result.explanations.get("p_1");
    expect(explanation?.kind).toBe("rules");
    expect(explanation?.fallbackReason).toBe("adapter_absent");
    expect(explanation?.modelVersion).toBeNull();
    expect(explanation?.toppings).toEqual([
      { kind: "semantic", label: "咖啡", status: "suspended", toppingId: "coffee" },
      expect.objectContaining({ kind: "person", status: "match", toppingId: "cat" }),
    ]);
    expect(toppingsThatLifted(explanation!).map((item) => item.toppingId)).toEqual(["cat"]);
  });

  test("the diagnostic score is the score the feed was ordered by", async () => {
    const entries = [
      entry(makePost({ createdAt: NOW - 1000, id: "p_old" })),
      entry(makePost({ createdAt: NOW, id: "p_new" })),
    ];
    const result = await runLocalPipeline(entries, cup([]), { explain: true, now: NOW });
    const scores = result.ranked.map((post) => result.explanations.get(post.id)!.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  test("is off unless asked for", async () => {
    const result = await runLocalPipeline([entry(makePost())], cup([]), { now: NOW });
    expect(result.explanations.size).toBe(0);
  });
});

describe("percentile and standing", () => {
  test("the top of the batch is 1 and the bottom is 0", () => {
    const batch = [0.1, 0.2, 0.3, 0.4, 0.5];
    expect(percentileOf(batch, 0.5)).toBe(1);
    expect(percentileOf(batch, 0.1)).toBe(0);
  });

  test("a batch too small to compare claims no standing", () => {
    expect(standingFor(3, 1)).toBe("uncompared");
    expect(standingFor(10, 0.95)).toBe("strong");
    expect(standingFor(10, 0.7)).toBe("some");
    expect(standingFor(10, 0.2)).toBe("weak");
  });
});
