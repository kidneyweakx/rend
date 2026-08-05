import { describe, expect, test } from "bun:test";
import { makePost } from "../algorithm/test-helpers";
import { recipeToppingSuggestions } from "./suggestions";

describe("recipeToppingSuggestions", () => {
  test("extracts real topics and authors without duplicate targets", () => {
    const first = makePost({
      id: "post-a",
      topics: ["咖啡", "日常"],
      author: { id: "author-a", handle: "軟爛的水豚#aaaa" },
    });
    const second = makePost({
      id: "post-b",
      topics: ["咖啡"],
      author: { id: "author-a", handle: "軟爛的水豚#aaaa" },
    });

    expect(recipeToppingSuggestions([first, second], [])).toEqual([
      { kind: "semantic", label: "#咖啡", target: "咖啡", source: "local" },
      { kind: "semantic", label: "#日常", target: "日常", source: "local" },
      {
        kind: "person",
        label: "軟爛的水豚#aaaa",
        target: "author-a",
        source: "local",
      },
    ]);
  });

  test("filters targets already in the cup and uses safe fallback when local posts are unavailable", () => {
    const existing = {
      id: "topping-a",
      kind: "semantic" as const,
      label: "#咖啡",
      strength: "normal" as const,
      target: "咖啡",
      createdBy: "user" as const,
    };

    expect(recipeToppingSuggestions([], [existing])).toEqual(
      expect.arrayContaining([
        {
          kind: "semantic",
          label: "#隨便啦",
          target: "隨便啦",
          source: "fallback",
        },
      ]),
    );
    expect(
      recipeToppingSuggestions([], [existing]).some(
        (item) => item.target === "咖啡",
      ),
    ).toBe(false);
  });
});
