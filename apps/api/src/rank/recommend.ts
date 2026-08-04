// 簡單推薦 — the whole ranker, and deliberately a small one.
//
// The one design decision worth stating out loud: **engagement is not a ranking
// signal**. Not reactions, not reply counts, not dwell time. A feed that ranks
// by engagement is a feed that learns to reward whatever provokes people, which
// is the exact product we are the opposite of. xrend ranks on two things it can
// read straight off the D1 candidate rows:
//
//   softness  — how little heat survived the cooler
//   freshness — how recently it was posted
//
// then arranges the winners so you do not get four cat posts or four posts from
// the same person in a row. That arrangement step is what makes the feed feel
// curated; the scoring is almost trivial on purpose.
//
// Pure and synchronous: no bucket, no clock, no network. That is what makes it
// testable, and it is also the seam the Gemini Flash reranker will slot into
// later — same input, same output shape, a model in the middle.

import type { FeedMode, PostCategory } from '@repo/core';
import { allowedCategoriesAt } from '@repo/core';

export interface Candidate {
  id: string;
  category: PostCategory;
  /** 0–1, from the stored heat report. */
  heat: number;
  authorId: string;
  createdAt: number;
}

export interface RecommendOptions {
  now: number;
  mode: FeedMode;
  limit: number;
  /** Posts the caller already has on screen. Excluded so pagination cannot repeat. */
  exclude?: ReadonlySet<string>;
}

// Blocks are *not* an option here. They used to be, back when reading the
// viewer's block list cost an R2 `list()` and the set arrived alongside the
// candidates. It is a subquery on the candidate scan now, so a blocked author's
// posts are never candidates in the first place — which keeps the property that
// mattered (a block stops content being *served*, not just displayed) while
// leaving this function with nothing to know about who is blocked.

const SOFTNESS_WEIGHT = 0.55;
const FRESHNESS_WEIGHT = 0.45;

/** A post is half as interesting every six hours. Slow — nothing here is news. */
const FRESHNESS_HALF_LIFE_HOURS = 6;

/** Do not show a third post in a row from the same category… */
const MAX_CATEGORY_RUN = 2;
/** …or a second in a row from the same person. */
const MAX_AUTHOR_RUN = 1;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function scoreCandidate(candidate: Candidate, now: number): number {
  const softness = 1 - clamp01(candidate.heat);
  const ageHours = Math.max(0, (now - candidate.createdAt) / 3_600_000);
  const freshness = Math.pow(0.5, ageHours / FRESHNESS_HALF_LIFE_HOURS);
  return SOFTNESS_WEIGHT * softness + FRESHNESS_WEIGHT * freshness;
}

/**
 * Greedy arrangement: walk the score-sorted list and take the best candidate
 * that does not extend a category or author run.
 *
 * When nothing satisfies both, the constraints are relaxed one at a time rather
 * than abandoned together — on a young instance where one person wrote every
 * post, the feed should still rotate categories instead of falling straight
 * back to raw score order.
 */
function arrange(sorted: readonly Candidate[], limit: number): Candidate[] {
  const remaining = [...sorted];
  const picked: Candidate[] = [];
  let categoryRun = 0;
  let authorRun = 0;

  while (picked.length < limit && remaining.length > 0) {
    const last = picked[picked.length - 1];
    const categoryOk = (candidate: Candidate) =>
      !last || candidate.category !== last.category || categoryRun < MAX_CATEGORY_RUN;
    const authorOk = (candidate: Candidate) =>
      !last || candidate.authorId !== last.authorId || authorRun < MAX_AUTHOR_RUN;

    let index = remaining.findIndex((candidate) => categoryOk(candidate) && authorOk(candidate));
    if (index < 0) index = remaining.findIndex(categoryOk);
    if (index < 0) index = remaining.findIndex(authorOk);
    if (index < 0) index = 0;

    const [next] = remaining.splice(index, 1);
    if (!next) break;

    categoryRun = last && next.category === last.category ? categoryRun + 1 : 1;
    authorRun = last && next.authorId === last.authorId ? authorRun + 1 : 1;
    picked.push(next);
  }

  return picked;
}

export function recommend(
  candidates: readonly Candidate[],
  { now, mode, limit, exclude }: RecommendOptions
): Candidate[] {
  const allowed = new Set(allowedCategoriesAt(mode === 'night_snack'));

  const eligible = candidates.filter(
    (candidate) => allowed.has(candidate.category) && !exclude?.has(candidate.id)
  );

  const sorted = eligible
    .map((candidate) => ({ candidate, score: scoreCandidate(candidate, now) }))
    // Ties break on id, which embeds the timestamp — so a page is reproducible.
    .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id))
    .map((entry) => entry.candidate);

  return arrange(sorted, limit);
}
