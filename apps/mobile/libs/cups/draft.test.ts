import { describe, expect, test } from "bun:test";
import { createDefaultCup, setSweetness, type RecipeDraft } from "@repo/core";
import {
  clearRecipeDraftSync,
  cupDraftKey,
  recipeDraftEqualsCup,
  readRecipeDraftSync,
  writeRecipeDraftSync,
} from "./draft";
import type { SyncKeyValueStore } from "./store";

function createStore(): SyncKeyValueStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getString: (key) => values.get(key),
    set: (key, value) => values.set(key, value),
    remove: (key) => values.delete(key),
  };
}

const profileKey = "guest:install";
const cup = createDefaultCup({ id: "cup-1", name: "日常杯", now: 1 });

function draft(): RecipeDraft {
  return { ice: "normal", sweetness: 50, toppings: [] };
}

describe("cup recipe drafts", () => {
  test("round-trips a validated draft and clears it", () => {
    const store = createStore();
    writeRecipeDraftSync(store, profileKey, cup.id, draft());

    expect(readRecipeDraftSync(store, profileKey, cup.id)).toEqual(draft());
    clearRecipeDraftSync(store, profileKey, cup.id);
    expect(store.values.has(cupDraftKey(profileKey, cup.id))).toBe(false);
  });

  test("drops malformed drafts instead of returning a plausible recipe", () => {
    const store = createStore();
    store.set(cupDraftKey(profileKey, cup.id), '{"sweetness":"sweet"}');

    expect(readRecipeDraftSync(store, profileKey, cup.id)).toBeNull();
    expect(store.values.has(cupDraftKey(profileKey, cup.id))).toBe(false);
  });

  test("detects unsaved scalar edits", () => {
    const changed = setSweetness(cup, 75).cup;
    expect(recipeDraftEqualsCup(draft(), cup)).toBe(true);
    expect(recipeDraftEqualsCup({ ...draft(), sweetness: 75 }, cup)).toBe(false);
    expect(recipeDraftEqualsCup({ ...draft(), sweetness: 75 }, changed)).toBe(
      true,
    );
  });
});
