// §7.4 / §13.2: the 「多一點」 cooldown stores hashes only, for 30 days.

import { describe, expect, test } from "bun:test";
import {
  readDeclinedSuggestionHashes,
  recordDeclinedSuggestions,
  suggestionTargetHash,
} from "./declined-suggestions";
import { DECLINED_SUGGESTION_MAX_AGE_MS, sweep } from "./retention";
import { createTestDatabase } from "./test-helpers";

const A = "account:u_a";
const NOW = 1_800_000_000_000;

describe("declined suggestions", () => {
  test("stores a hash of the normalized target, never the target", async () => {
    const db = await createTestDatabase();
    await recordDeclinedSuggestions(db, A, [{ kind: "semantic", target: " 咖啡 " }], NOW);

    const rows = await db.getAllAsync<{ target_hash: string }>(
      "SELECT target_hash FROM declined_suggestions WHERE profile_key = ?",
      [A],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.target_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]?.target_hash).not.toContain("咖啡");
    // Normalization is the cup schema's: the same topping, the same hash.
    expect(rows[0]?.target_hash).toBe(suggestionTargetHash("semantic", "咖啡"));
    expect(suggestionTargetHash("semantic", "咖啡")).not.toBe(
      suggestionTargetHash("person", "咖啡"),
    );
  });

  test("expires after 30 days, by read and by sweep", async () => {
    const db = await createTestDatabase();
    await recordDeclinedSuggestions(db, A, [{ kind: "semantic", target: "舊" }], NOW - DECLINED_SUGGESTION_MAX_AGE_MS - 1);
    await recordDeclinedSuggestions(db, A, [{ kind: "semantic", target: "新" }], NOW);

    const live = await readDeclinedSuggestionHashes(db, A, NOW);
    expect([...live]).toEqual([suggestionTargetHash("semantic", "新")]);

    const result = await sweep(db, A, NOW);
    expect(result.declinesRemoved).toBe(1);
  });
});
