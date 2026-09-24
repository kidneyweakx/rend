// Where the feed leaves its per-post diagnostics for the feedback sheet.
//
// In memory, on purpose. A diagnostic describes one ranking pass — this `now`,
// this batch, this model state — so persisting it would mean showing yesterday's
// reasons for a card the reader is looking at today. A post that came from the
// MMKV viewport on a cold start therefore has none until the next ranking pass,
// and the sheet says so instead of reconstructing one (rule 8).
//
// Not React state either: nothing re-renders when these change. They are read
// once, when somebody opens the sheet.

import type { PostExplanation } from "./explain";

/** Roughly five pages. Older cards fall back to "no diagnosis for this one". */
const MAX_EXPLANATIONS = 100;

interface Snapshot {
  profileKey: string;
  cupId: string;
  byPost: Map<string, PostExplanation>;
}

let explanations: Snapshot | null = null;
let suspended: { profileKey: string; avoidIds: Set<string> } | null = null;

/**
 * Record one ranking pass: its per-post diagnostics and which semantic avoids
 * it could not run. The feed calls this once per pass, whatever triggered it.
 *
 * Appended rather than replaced: a second page does not make the first page's
 * reasons any less true, and a post re-ranked by a later pass simply gets the
 * later pass's reasons. Each diagnostic carries the cup revision it was made
 * under, so a card left over from before a recipe change can say so.
 */
export function rememberFeedPass(
  profileKey: string,
  cupId: string,
  pass: {
    explanations: ReadonlyMap<string, PostExplanation>;
    suspendedSemanticAvoids: readonly { id: string }[];
  },
): void {
  const sameView =
    explanations?.profileKey === profileKey && explanations.cupId === cupId;
  const byPost =
    sameView && explanations ? explanations.byPost : new Map<string, PostExplanation>();
  for (const [postId, explanation] of pass.explanations) {
    byPost.delete(postId);
    byPost.set(postId, explanation);
  }
  while (byPost.size > MAX_EXPLANATIONS) {
    const oldest = byPost.keys().next().value;
    if (oldest === undefined) break;
    byPost.delete(oldest);
  }
  explanations = { profileKey, cupId, byPost };
  suspended = {
    profileKey,
    avoidIds: new Set(pass.suspendedSemanticAvoids.map((avoid) => avoid.id)),
  };
}

export function readExplanation(
  profileKey: string,
  cupId: string,
  postId: string,
): PostExplanation | null {
  if (explanations?.profileKey !== profileKey || explanations.cupId !== cupId) {
    return null;
  }
  return explanations.byPost.get(postId) ?? null;
}

/**
 * Which semantic avoids the last ranking pass could not evaluate (§7.3) — the
 * avoid settings page marks them 暫停 from this. `null` when no pass has run
 * for this profile yet this session, which the page says rather than guessing.
 */
export function readSuspendedAvoids(profileKey: string): ReadonlySet<string> | null {
  return suspended?.profileKey === profileKey ? suspended.avoidIds : null;
}

/** 「重置我的演算法」 — a diagnosis of a recipe that no longer exists is not one. */
export function forgetExplanations(): void {
  explanations = null;
  suspended = null;
}
