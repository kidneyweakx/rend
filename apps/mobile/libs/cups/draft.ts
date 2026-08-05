import { RecipeDraftSchema, type Cup, type RecipeDraft } from "@repo/core";
import * as v from "valibot";
import type { SyncKeyValueStore } from "./store";

export const CUP_DRAFT_KEY_PREFIX = "cups.draft.v1.";

export function cupDraftKey(profileKey: string, cupId: string): string {
  return `${CUP_DRAFT_KEY_PREFIX}${profileKey}.${cupId}`;
}

export function readRecipeDraftSync(
  store: SyncKeyValueStore,
  profileKey: string,
  cupId: string,
): RecipeDraft | null {
  const key = cupDraftKey(profileKey, cupId);
  const raw = store.getString(key);
  if (raw === null || raw === undefined) return null;

  try {
    const parsed = v.safeParse(RecipeDraftSchema, JSON.parse(raw));
    if (parsed.success) return parsed.output;
  } catch {
    // A malformed draft is recoverable data, not a reason to disturb the cup.
  }
  store.remove(key);
  return null;
}

export function writeRecipeDraftSync(
  store: SyncKeyValueStore,
  profileKey: string,
  cupId: string,
  draft: RecipeDraft,
): void {
  const parsed = v.safeParse(RecipeDraftSchema, draft);
  if (!parsed.success) throw new TypeError("Cannot persist invalid cup draft");
  store.set(cupDraftKey(profileKey, cupId), JSON.stringify(parsed.output));
}

export function clearRecipeDraftSync(
  store: SyncKeyValueStore,
  profileKey: string,
  cupId: string,
): void {
  store.remove(cupDraftKey(profileKey, cupId));
}

export function recipeDraftFromCup(cup: Cup): RecipeDraft {
  return {
    ice: cup.ice,
    sweetness: cup.sweetness,
    toppings: cup.toppings.map((topping) => ({ ...topping })),
  };
}

export function recipeDraftEqualsCup(draft: RecipeDraft, cup: Cup): boolean {
  return JSON.stringify(draft) === JSON.stringify(recipeDraftFromCup(cup));
}
