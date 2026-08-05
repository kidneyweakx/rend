import { describe, expect, test } from "bun:test";
import fixtures from "./fixtures/golden-pairs.json";

describe("Chinese embedding golden fixtures", () => {
  test("contains at least 200 one-positive/one-negative pairwise preferences", () => {
    expect(fixtures.pairs.length).toBeGreaterThanOrEqual(200);
    expect(fixtures.balance).toEqual({
      negativeExamples: fixtures.pairs.length,
      positiveExamples: fixtures.pairs.length,
    });
    expect(new Set(fixtures.pairs.map((pair) => pair.id)).size).toBe(
      fixtures.pairs.length,
    );
    for (const pair of fixtures.pairs) {
      expect(pair.anchor.length).toBeGreaterThan(0);
      expect(pair.positive.length).toBeGreaterThan(0);
      expect(pair.negative.length).toBeGreaterThan(0);
      expect(pair.positive).not.toBe(pair.negative);
    }
  });

  test("is primarily Traditional Chinese and covers every required edge group", () => {
    const count = (coverage: string) =>
      fixtures.pairs.filter((pair) =>
        (pair.coverage as string[]).includes(coverage),
      ).length;

    expect(count("zh-Hant")).toBeGreaterThan(fixtures.pairs.length / 2);
    expect(count("zh-Hans")).toBeGreaterThanOrEqual(10);
    expect(count("mixed-zh-en")).toBeGreaterThanOrEqual(10);
    expect(count("hashtag")).toBeGreaterThanOrEqual(5);
    expect(count("emoji")).toBeGreaterThanOrEqual(5);
    expect(count("very-short")).toBeGreaterThanOrEqual(5);
  });

  test("contains at least 60 same-domain hard negatives", () => {
    const hardNegatives = fixtures.pairs.filter((pair) =>
      (pair.coverage as string[]).includes("hard-negative"),
    );

    expect(hardNegatives.length).toBeGreaterThanOrEqual(60);
    for (const pair of hardNegatives) {
      expect(pair.coverage).toContain("zh-Hant");
    }
  });
});
