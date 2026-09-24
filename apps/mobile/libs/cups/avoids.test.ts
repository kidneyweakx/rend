import { describe, expect, test } from "bun:test";
import { addAvoidRule, hasAvoidRule, removeAvoidRule } from "./avoids";

const NOW = 1_800_000_000_000;

describe("avoid rule transitions", () => {
  test("normalizes the way the ranker does and keeps one rule per kind+target", () => {
    const first = addAvoidRule([], { id: "a1", kind: "keyword", now: NOW, target: " 政治 " });
    expect(first.kind).toBe("added");
    if (first.kind !== "added") return;
    expect(first.rule.target).toBe("政治");

    const again = addAvoidRule(first.avoids, { id: "a2", kind: "keyword", now: NOW, target: "政治" });
    expect(again.kind).toBe("duplicate");

    // Same text, different kind, is a different rule.
    expect(
      addAvoidRule(first.avoids, { id: "a3", kind: "semantic", now: NOW, target: "政治" }).kind,
    ).toBe("added");
    expect(hasAvoidRule(first.avoids, "keyword", "政治 ")).toBe(true);
  });

  test("refuses an empty target and removes by id", () => {
    expect(addAvoidRule([], { id: "a", kind: "keyword", now: NOW, target: "  " }).kind).toBe(
      "invalid",
    );
    const added = addAvoidRule([], { id: "a", kind: "author", now: NOW, target: "u_1" });
    if (added.kind !== "added") throw new Error("expected added");
    expect(removeAvoidRule(added.avoids, "a")).toEqual([]);
  });
});
