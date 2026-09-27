// xrend has no likes and no reposts — nothing that can be weaponised into a
// scoreboard or a dunk. Three reactions, all of them low-stakes.
//
// Display labels live in the app's i18n catalog, not here: this module is
// shared with the API, which has no business holding user-facing Chinese.

export const REACTION_KINDS = ['sip', 'melt', 'drift'] as const;

export type ReactionKind = (typeof REACTION_KINDS)[number];

/** 🧋 喝一口 / 🫠 融化了 / ☁️ 飄過 */
export const REACTION_EMOJI: Record<ReactionKind, string> = {
  sip: '🧋',
  melt: '🫠',
  drift: '☁️',
};

export type ReactionCounts = Record<ReactionKind, number>;

export function emptyReactionCounts(): ReactionCounts {
  return { sip: 0, melt: 0, drift: 0 };
}

export function isReactionKind(value: unknown): value is ReactionKind {
  return typeof value === 'string' && (REACTION_KINDS as readonly string[]).includes(value);
}

/**
 * Total reactions on a post. Deliberately *not* a ranking signal: the ranker
 * lives on the device (`ranking.ts`) and engagement is not one of its inputs.
 */
export function totalReactions(counts: ReactionCounts): number {
  return counts.sip + counts.melt + counts.drift;
}
