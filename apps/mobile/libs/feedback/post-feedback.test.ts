// §14.1 / §7.4 / §18.1: every 「多一點」 option traces to the post that produced
// it, accepting is the only thing that bumps revision, 「少一點」 only walks an
// existing topping down, and avoid options come from the post itself.

import { describe, expect, test } from "bun:test";
import {
  createDefaultCup,
  type Cup,
  type CupsState,
  type Post,
  type Topping,
} from "@repo/core";
import { suggestionTargetHash } from "../algorithm/declined-suggestions";
import { makePost } from "../algorithm/test-helpers";
import {
  acceptMoreOption,
  avoidOptionsForPost,
  formatTargetsOf,
  moreOptionsForPost,
  stepDownTopping,
  toppingFromOption,
} from "./post-feedback";

const NOW = 1_800_000_000_000;

function cup(toppings: Topping[] = []): Cup {
  return { ...createDefaultCup({ id: "cup_daily", name: "日常杯", now: NOW }), toppings };
}

function state(toppings: Topping[] = []): CupsState {
  return { activeCupId: "cup_daily", cups: [cup(toppings)] };
}

function topping(id: string, overrides: Partial<Topping> = {}): Topping {
  return {
    createdBy: "user",
    id,
    kind: "semantic",
    label: id,
    strength: "normal",
    target: id,
    ...overrides,
  };
}

function post(overrides: Partial<Post> = {}): Post {
  return makePost({
    author: { handle: "@cat@example.social", id: "u_cat" },
    text: "今天的拿鐵很好喝",
    topics: ["咖啡", "早餐"],
    ...overrides,
  });
}

describe("「多一點」 options", () => {
  test("come only from the post's topics, author and length form", () => {
    const source = post();
    const options = moreOptionsForPost(source, cup(), [], new Set());

    expect(options.length).toBeGreaterThanOrEqual(1);
    expect(options.length).toBeLessThanOrEqual(3);
    for (const option of options) {
      if (option.kind === "semantic") expect(source.topics).toContain(option.target);
      if (option.kind === "person") expect(option.target).toBe(source.author.id);
      if (option.kind === "format") expect(formatTargetsOf(source)).toContain(option.target);
    }
    // Interleaved, so the author is not crowded out by a second hashtag.
    expect(options.map((option) => option.kind)).toEqual(["semantic", "person", "format"]);
  });

  test("never offer what the cup already has or what is avoided", () => {
    const options = moreOptionsForPost(
      post(),
      cup([topping("coffee", { target: "咖啡" })]),
      [{ createdAt: NOW, id: "a", kind: "author", target: "u_cat" }],
      new Set(),
    );

    expect(options.some((option) => option.target === "咖啡")).toBe(false);
    expect(options.some((option) => option.kind === "person")).toBe(false);
  });

  test("recently declined options sink behind the rest instead of vanishing", () => {
    const declined = new Set([suggestionTargetHash("semantic", "咖啡")]);
    const options = moreOptionsForPost(post({ topics: ["咖啡"] }), cup(), [], declined);

    expect(options.at(-1)).toMatchObject({ declined: true, target: "咖啡" });
    expect(options[0]?.declined).toBe(false);
  });

  test("a post with no topics still offers its author and form, and nothing invented", () => {
    const options = moreOptionsForPost(post({ topics: [] }), cup(), [], new Set());
    expect(options.every((option) => option.kind !== "semantic")).toBe(true);
  });
});

describe("accepting an option", () => {
  test("creates an accepted_suggestion topping and bumps revision exactly once", () => {
    const [option] = moreOptionsForPost(post(), cup(), [], new Set());
    if (!option) throw new Error("expected an option");
    const result = acceptMoreOption(
      state(),
      "cup_daily",
      toppingFromOption(option, option.label ?? "短文字", "t_new"),
      NOW + 1,
    );

    expect(result.kind).toBe("applied");
    if (result.kind !== "applied") return;
    expect(result.cup.revision).toBe(1);
    expect(result.cup.toppings).toHaveLength(1);
    expect(result.cup.toppings[0]?.createdBy).toBe("accepted_suggestion");
    expect(result.state.cups[0]).toEqual(result.cup);
  });

  test("a sixth topping starts the replace flow, and replacing names the victim", () => {
    const full = state(["a", "b", "c", "d", "e"].map((id) => topping(id)));
    const incoming = topping("f");

    const first = acceptMoreOption(full, "cup_daily", incoming, NOW);
    expect(first.kind).toBe("replace_required");

    const replaced = acceptMoreOption(full, "cup_daily", incoming, NOW, "c");
    expect(replaced.kind).toBe("applied");
    if (replaced.kind !== "applied") return;
    expect(replaced.cup.toppings.map((item) => item.id)).toEqual(["a", "b", "f", "d", "e"]);
  });
});

describe("「少一點」", () => {
  test("walks extra → normal → light → removed, one applied step at a time", () => {
    let current = state([topping("coffee", { strength: "extra" })]);
    const seen: (string | null)[] = [];
    for (let step = 0; step < 3; step += 1) {
      const result = stepDownTopping(current, "cup_daily", "coffee", NOW + step);
      expect(result.kind).toBe("applied");
      if (result.kind !== "applied") return;
      current = result.state;
      seen.push(result.cup.toppings[0]?.strength ?? null);
    }
    expect(seen).toEqual(["normal", "light", null]);
    expect(current.cups[0]?.revision).toBe(3);
  });

  test("creates nothing outside the cup schema", () => {
    const result = stepDownTopping(state([topping("coffee")]), "cup_daily", "coffee", NOW);
    if (result.kind !== "applied") throw new Error("expected applied");
    expect(Object.keys(result.state).sort()).toEqual(["activeCupId", "cups"]);
    expect(Object.keys(result.cup).sort()).toEqual(Object.keys(cup()).sort());
  });

  test("an unknown topping changes nothing", () => {
    expect(stepDownTopping(state(), "cup_daily", "ghost", NOW).kind).toBe("not_found");
  });
});

describe("「避雷」 options", () => {
  test("offer the author, each delivering channel and the topics, minus existing avoids", () => {
    const options = avoidOptionsForPost(
      post(),
      [
        { kind: "subscribed_source", sourceId: "tag:klog.tw:%E5%92%96%E5%95%A1" },
        { kind: "explore" },
      ],
      [{ createdAt: NOW, id: "a", kind: "keyword", target: "早餐" }],
    );

    expect(options.map(({ kind, target }) => `${kind}:${target}`)).toEqual([
      "author:u_cat",
      "source:tag:klog.tw:%E5%92%96%E5%95%A1",
      "keyword:咖啡",
    ]);
    expect(options[1]?.label).toBe("#咖啡 · klog.tw");
  });
});
