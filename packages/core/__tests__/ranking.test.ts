import { describe, expect, test } from "bun:test";
import {
  SCORING_VERSION,
  explainRanked,
  hardFilter,
  rankCup,
  rankCupDetailed,
  scoreCandidate,
  toRankable,
  type RankInput,
  type RankableCandidate,
} from "../src/ranking";
import type { DeliveryReason, Post } from "../src/schemas";

const NOW = 1_800_000_000_000;

function reason(
  kind: DeliveryReason["kind"],
  suffix = "source-1",
): DeliveryReason {
  if (kind === "following") return { kind, label: "@person@example.social" };
  if (kind === "subscribed_source") return { kind, sourceId: suffix };
  return { kind };
}

function candidate(
  id: string,
  overrides: Partial<RankableCandidate> = {},
): RankableCandidate {
  const text = "一段安靜的內容";
  return {
    id,
    text,
    category: "soft_daily",
    heatScore: 0.1,
    createdAt: NOW,
    authorId: `author-${id}`,
    topics: [],
    deliveryReasons: [reason("following")],
    characterCount: Array.from(text).length,
    ...overrides,
  };
}

function input(overrides: Partial<RankInput> = {}): RankInput {
  return {
    candidates: [],
    recipe: { sweetness: 50, ice: "normal", toppings: [] },
    now: NOW,
    ...overrides,
  };
}

function post(overrides: Partial<Post> = {}): Post {
  return {
    id: "post-1",
    author: { id: "author-1", handle: "@author-1@example.social" },
    text: "咖啡與貓",
    originalText: null,
    category: "soft_daily",
    heat: { score: 0.1, level: "calm", signals: [] },
    softenedBy: "none",
    createdAt: NOW,
    reactions: { sip: 0, melt: 0, drift: 0 },
    viewerReaction: null,
    topics: ["咖啡"],
    remote: null,
    images: [],
    raw: false,
    hidden: false,
    ...overrides,
  };
}

describe("toRankable", () => {
  test("keeps only the ranking projection and drops reactions", () => {
    const deliveryReasons = [reason("following")];
    const first = toRankable(
      post({ reactions: { sip: 0, melt: 0, drift: 0 } }),
      deliveryReasons,
    );
    const second = toRankable(
      post({ reactions: { sip: 999, melt: 999, drift: 999 } }),
      deliveryReasons,
    );
    expect(first).toEqual(second);
    expect(first).toEqual({
      id: "post-1",
      text: "咖啡與貓",
      category: "soft_daily",
      heatScore: 0.1,
      createdAt: NOW,
      authorId: "author-1",
      topics: ["咖啡"],
      deliveryReasons,
      characterCount: 4,
    });
  });

  test("does not make dwell or viewability data expressible as ranker input", () => {
    // The `@ts-expect-error` lines are the assertion: §18.1 asks for these to be
    // *unrepresentable*, not merely unused, so the check has to fail at compile
    // time. If `RankableCandidate` ever grew one of these fields the directive
    // would become unused and `tsc` would fail on the directive itself.
    // @ts-expect-error RankableCandidate intentionally has no dwell field.
    const withDwell: RankableCandidate = { ...candidate("a"), dwellMs: 12_000 };
    const withViewability: RankableCandidate = {
      ...candidate("b"),
      // @ts-expect-error RankableCandidate intentionally has no viewability field.
      viewability: 1,
    };
    void withDwell;
    void withViewability;

    // And the projection is where it is enforced at runtime: nothing it produces
    // carries an engagement or observation key for a later stage to find.
    expect(
      Object.keys(toRankable(post(), [reason("following")])).sort(),
    ).toEqual([
      "authorId",
      "category",
      "characterCount",
      "createdAt",
      "deliveryReasons",
      "heatScore",
      "id",
      "text",
      "topics",
    ]);
  });
});

describe("semantic rules are judged per batch, never per post", () => {
  const avoidRule = {
    id: "avoid-politics",
    kind: "semantic" as const,
    target: "選舉",
    createdAt: NOW,
  };

  test("a semantic avoid without a calibrated threshold is suspended, not approximated", () => {
    const candidates = [candidate("a"), candidate("b"), candidate("c")];
    const result = hardFilter(
      candidates,
      input({ candidates, avoids: [avoidRule], similarity: () => 0.9 }),
    );

    // No threshold: nothing may be dropped on the rule's behalf, and the screen
    // has to be told so it can mark it 暫停 (§7.3).
    expect(result.dropped).toEqual([]);
    expect(result.suspendedSemanticAvoids.map((rule) => rule.id)).toEqual([
      "avoid-politics",
    ]);
  });

  test("with a threshold it drops at or above it and keeps everything below", () => {
    const candidates = [candidate("hit"), candidate("near"), candidate("miss")];
    const cosines: Record<string, number> = {
      hit: 0.82,
      near: 0.79,
      miss: 0.1,
    };
    const result = hardFilter(
      candidates,
      input({
        candidates,
        avoids: [avoidRule],
        semanticAvoidThreshold: 0.8,
        similarity: (postId) => cosines[postId] ?? null,
      }),
    );

    expect(result.candidates.map((item) => item.id)).toEqual(["near", "miss"]);
    expect(result.dropped[0]?.reason).toBe("semantic_avoid");
    expect(result.suspendedSemanticAvoids).toEqual([]);
  });

  test("one unembedded post suspends the avoid for the batch rather than letting it through unjudged", () => {
    const candidates = [candidate("embedded"), candidate("pending")];
    const result = hardFilter(
      candidates,
      input({
        candidates,
        avoids: [avoidRule],
        semanticAvoidThreshold: 0.5,
        similarity: (postId) => (postId === "embedded" ? 0.99 : null),
      }),
    );

    expect(result.candidates.map((item) => item.id)).toEqual([
      "embedded",
      "pending",
    ]);
    expect(result.suspendedSemanticAvoids.map((rule) => rule.id)).toEqual([
      "avoid-politics",
    ]);
  });

  test("embedding-cache warmth cannot change the ranked order", () => {
    // The failure this pins: if similarity were consulted per post, the one that
    // happened to be embedded already would collect a topping contribution its
    // otherwise-identical neighbour could not — so the feed would reorder itself
    // as the cache filled, with no new information about any post.
    const coffee = {
      id: "coffee",
      kind: "semantic" as const,
      label: "咖啡",
      strength: "normal" as const,
      target: "咖啡",
      createdBy: "user" as const,
    };
    const candidates = [
      candidate("older", { createdAt: NOW - 60_000 }),
      candidate("newer", { createdAt: NOW }),
    ];
    const recipe = {
      sweetness: 50 as const,
      ice: "normal" as const,
      toppings: [coffee],
    };

    const cold = rankCup(input({ candidates, recipe }));
    const halfWarm = rankCup(
      input({
        candidates,
        recipe,
        similarity: (postId) => (postId === "older" ? 0.95 : null),
      }),
    );

    expect(halfWarm.map((item) => item.id)).toEqual(
      cold.map((item) => item.id),
    );
  });

  test("a fully read batch does use the model", () => {
    const coffee = {
      id: "coffee",
      kind: "semantic" as const,
      label: "咖啡",
      strength: "normal" as const,
      target: "咖啡",
      createdBy: "user" as const,
    };
    const candidates = [candidate("far"), candidate("near")];
    const result = rankCupDetailed(
      input({
        candidates,
        recipe: { sweetness: 50, ice: "normal", toppings: [coffee] },
        similarity: (postId) => (postId === "near" ? 0.9 : -0.2),
      }),
    );

    expect(result.semanticActive).toBe(true);
    expect(result.ranked[0]?.id).toBe("near");
  });
});

describe("rankCup", () => {
  test("is deterministic for the same candidates, recipe, and versions", () => {
    const candidates = [
      candidate("b", { createdAt: NOW - 1_000 }),
      candidate("a", { createdAt: NOW - 1_000 }),
    ];
    const options = input({ candidates, modelVersion: "model-1" });
    expect(rankCup(options).map((item) => item.id)).toEqual(
      rankCup(options).map((item) => item.id),
    );
    expect(SCORING_VERSION).toBeTypeOf("string");
  });

  test("strengthening a matching topping never lowers its score", () => {
    const matching = candidate("matching", { topics: ["咖啡"] });
    const light = input({
      candidates: [matching],
      recipe: {
        sweetness: 0 as const,
        ice: "normal" as const,
        toppings: [
          {
            id: "coffee",
            kind: "semantic",
            label: "咖啡",
            strength: "light",
            target: "咖啡",
            createdBy: "user",
          },
        ],
      },
      similarity: () => 0.9,
    });
    const extra = {
      ...light,
      recipe: {
        ...light.recipe,
        toppings: [
          { ...light.recipe.toppings[0]!, strength: "extra" as const },
        ],
      },
    };
    expect(scoreCandidate(matching, extra)).toBeGreaterThanOrEqual(
      scoreCandidate(matching, light),
    );
  });

  test("sweetness zero still lets explicit toppings rank Following and Channels", () => {
    const explicit = candidate("explicit", {
      topics: ["咖啡"],
      deliveryReasons: [reason("following")],
    });
    const untagged = candidate("untagged", {
      deliveryReasons: [reason("following")],
    });
    const ranked = rankCup(
      input({
        candidates: [untagged, explicit],
        recipe: {
          sweetness: 0,
          ice: "normal",
          toppings: [
            {
              id: "coffee",
              kind: "semantic",
              label: "咖啡",
              strength: "normal",
              target: "咖啡",
              createdBy: "user",
            },
          ],
        },
        similarity: (postId) => (postId === "explicit" ? 0.9 : 0),
      }),
    );
    expect(ranked.map((item) => item.id)).toEqual(["explicit", "untagged"]);

    const channelExplicit = candidate("channel-explicit", {
      topics: ["咖啡"],
      deliveryReasons: [reason("subscribed_source", "coffee")],
    });
    const channelUntagged = candidate("channel-untagged", {
      deliveryReasons: [reason("subscribed_source", "coffee")],
    });
    expect(
      rankCup(
        input({
          candidates: [channelUntagged, channelExplicit],
          recipe: {
            sweetness: 0,
            ice: "normal",
            toppings: [
              {
                id: "coffee",
                kind: "semantic",
                label: "咖啡",
                strength: "normal",
                target: "咖啡",
                createdBy: "user",
              },
            ],
          },
          similarity: (postId) => (postId === "channel-explicit" ? 0.9 : 0),
        }),
      ).map((item) => item.id),
    ).toEqual(["channel-explicit", "channel-untagged"]);
  });

  test("sweetness zero excludes pure Explore but keeps mixed delivery", () => {
    const explore = candidate("explore", {
      deliveryReasons: [reason("explore")],
    });
    const mixed = candidate("mixed", {
      deliveryReasons: [
        reason("explore"),
        reason("subscribed_source", "source-1"),
      ],
    });
    const ranked = rankCup(
      input({
        candidates: [explore, mixed],
        recipe: { sweetness: 0, ice: "normal", toppings: [] },
      }),
    );
    expect(ranked.map((item) => item.id)).toEqual(["mixed"]);
  });

  test("hard avoids cannot be restored by a high score", () => {
    const avoided = candidate("avoided", {
      text: "這篇含有垃圾關鍵字",
      heatScore: 0,
    });
    const kept = candidate("kept", { text: "這篇很平靜", heatScore: 0.2 });
    const options = input({
      candidates: [avoided, kept],
      avoids: [
        { id: "avoid-1", kind: "keyword", target: " 垃圾 ", createdAt: NOW },
      ],
    });
    expect(rankCup(options).map((item) => item.id)).toEqual(["kept"]);
    expect(hardFilter(options.candidates, options).dropped[0]?.reason).toBe(
      "keyword_avoid",
    );
  });

  test("changing source reaction counts cannot change the ranked order", () => {
    const reasons = [reason("following")];
    const posts = [
      post({ id: "post-a", createdAt: NOW - 1_000 }),
      post({ id: "post-b", createdAt: NOW - 2_000 }),
    ];
    const first = posts.map((item) => toRankable(item, reasons));
    const changed = posts.map((item) =>
      toRankable(
        { ...item, reactions: { sip: 10_000, melt: 20_000, drift: 30_000 } },
        reasons,
      ),
    );
    const recipe: RankInput["recipe"] = {
      sweetness: 50,
      ice: "normal",
      toppings: [],
    };
    expect(
      rankCup(input({ candidates: first, recipe })).map((item) => item.id),
    ).toEqual(
      rankCup(input({ candidates: changed, recipe })).map((item) => item.id),
    );
  });
});

describe("arrangement and diagnostics", () => {
  test("enforces author, category, and delivery-source runs when possible", () => {
    const candidates = [
      candidate("a", {
        authorId: "author-a",
        category: "cat_calories",
        deliveryReasons: [reason("subscribed_source", "source-a")],
      }),
      candidate("b", {
        authorId: "author-b",
        category: "cat_calories",
        deliveryReasons: [reason("subscribed_source", "source-b")],
      }),
      candidate("c", {
        authorId: "author-a",
        category: "food_treaty",
        deliveryReasons: [reason("subscribed_source", "source-a")],
      }),
      candidate("d", {
        authorId: "author-b",
        category: "food_treaty",
        deliveryReasons: [reason("subscribed_source", "source-b")],
      }),
    ];
    const ranked = rankCup(input({ candidates }));
    for (let index = 1; index < ranked.length; index += 1) {
      expect(ranked[index]?.authorId).not.toBe(ranked[index - 1]?.authorId);
    }
    for (let index = 2; index < ranked.length; index += 1) {
      const run =
        ranked[index]?.category === ranked[index - 1]?.category &&
        ranked[index - 1]?.category === ranked[index - 2]?.category;
      expect(run).toBe(false);
    }
    let sourceRun = 0;
    for (let index = 0; index < ranked.length; index += 1) {
      const source = ranked[index]?.deliveryReasons.find(
        (deliveryReason) => deliveryReason.kind === "subscribed_source",
      );
      const previousSource = ranked[index - 1]?.deliveryReasons.find(
        (deliveryReason) => deliveryReason.kind === "subscribed_source",
      );
      sourceRun =
        source?.kind === "subscribed_source" &&
        previousSource?.kind === "subscribed_source" &&
        source.sourceId === previousSource.sourceId
          ? sourceRun + 1
          : 1;
      expect(sourceRun).toBeLessThanOrEqual(2);
    }
  });

  test("relaxes an unsatisfiable arrangement constraint without dropping candidates", () => {
    const candidates = [
      candidate("a", { authorId: "same-author", category: "cat_calories" }),
      candidate("b", { authorId: "same-author", category: "food_treaty" }),
      candidate("c", { authorId: "same-author", category: "useless_fact" }),
    ];
    expect(rankCup(input({ candidates })).map((item) => item.id)).toHaveLength(
      3,
    );
  });

  test("rules fallback cannot carry a semantic explanation", () => {
    const explanation = explainRanked(
      candidate("plain"),
      input({ candidates: [candidate("plain")] }),
    );
    expect(explanation.kind).toBe("rules");
    expect("semantic" in explanation).toBe(false);
    expect(explanation.scoringVersion).toBe(SCORING_VERSION);
  });

  test("a real similarity produces the semantic explanation variant", () => {
    const item = candidate("semantic", { topics: ["咖啡"] });
    const explanation = explainRanked(
      item,
      input({
        candidates: [item],
        modelVersion: "model-1",
        similarity: () => 0.91,
        recipe: {
          sweetness: 50,
          ice: "normal",
          toppings: [
            {
              id: "coffee",
              kind: "semantic",
              label: "咖啡",
              strength: "normal",
              target: "咖啡",
              createdBy: "user",
            },
          ],
        },
      }),
    );
    expect(explanation.kind).toBe("semantic");
    if (explanation.kind === "semantic") {
      expect(explanation.modelVersion).toBe("model-1");
      expect(explanation.cosines).toEqual([
        { toppingId: "coffee", value: 0.91 },
      ]);
    }
  });
});
