// Avoid-rule transitions (§7.3) — the writes the feedback sheet and the avoid
// settings page share.
//
// Pure: they take the current list and return the next one, and the caller
// persists it with `writeAvoidRulesSync`. Validation and normalization are the
// core schema's, so 「 咖啡 」 and 「咖啡」 are one rule here for the same reason
// they are one rule to the ranker.

import { AvoidRuleSchema, type AvoidRule, type AvoidRuleKind } from "@repo/core";
import * as v from "valibot";

export type AddAvoidRuleResult =
  | { kind: "added"; avoids: AvoidRule[]; rule: AvoidRule }
  | { kind: "duplicate"; existing: AvoidRule }
  | { kind: "invalid" };

export function addAvoidRule(
  avoids: readonly AvoidRule[],
  input: { id: string; kind: AvoidRuleKind; target: string; now: number },
): AddAvoidRuleResult {
  const parsed = v.safeParse(AvoidRuleSchema, {
    id: input.id,
    kind: input.kind,
    target: input.target,
    createdAt: input.now,
  });
  if (!parsed.success) return { kind: "invalid" };

  const rule = parsed.output;
  // §7.3 「同 kind＋normalized target 只存一條」. Existing rules were
  // normalized by the same schema when they were written.
  const existing = avoids.find(
    (candidate) =>
      candidate.kind === rule.kind && candidate.target === rule.target,
  );
  if (existing) return { kind: "duplicate", existing };

  return { kind: "added", avoids: [...avoids, rule], rule };
}

export function removeAvoidRule(
  avoids: readonly AvoidRule[],
  id: string,
): AvoidRule[] {
  return avoids.filter((rule) => rule.id !== id);
}

/** Does an avoid already cover this (kind, target)? Normalized the schema's way. */
export function hasAvoidRule(
  avoids: readonly AvoidRule[],
  kind: AvoidRuleKind,
  target: string,
): boolean {
  const parsed = v.safeParse(AvoidRuleSchema, {
    id: "probe",
    kind,
    target,
    createdAt: 0,
  });
  if (!parsed.success) return false;
  return avoids.some(
    (rule) => rule.kind === kind && rule.target === parsed.output.target,
  );
}
