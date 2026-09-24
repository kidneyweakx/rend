// What one read of a source can vouch for, and what went wrong when it could not.
//
// ## The covered window
//
// A read returns the newest page of a source, not its history. That page is
// still evidence about *more* than the posts it contains: every post the source
// published between the oldest and newest entry on the page should be on it.
// So a post we imported earlier whose timestamp falls inside that span and is
// missing from the page has been deleted, made non-public, given a content
// warning, or — for a tag — edited out of the room. Each of those means we
// should no longer be carrying it.
//
// This is how an author's delete reaches a copy that nobody pushed a `Delete`
// for: xrend polls, it does not follow, so the push never comes. Anything
// outside the window says nothing — an old post falling off the first page is
// the page moving, not the post going away — and is left for the ordinary
// retention sweep.
//
// The window is computed over *every* entry looked at, rejected ones included:
// a boost or a CW'd post on the page is still proof that the page reaches back
// that far.

import type { SourceProblem } from '../schemas';

export interface CoveredWindow {
  /** Oldest timestamp among the entries read. Inclusive. */
  oldest: number;
  /** Newest timestamp among the entries read. Inclusive. */
  newest: number;
}

export function windowOf(timestamps: readonly number[]): CoveredWindow | null {
  let oldest = Number.POSITIVE_INFINITY;
  let newest = Number.NEGATIVE_INFINITY;
  for (const at of timestamps) {
    if (!Number.isFinite(at)) continue;
    if (at < oldest) oldest = at;
    if (at > newest) newest = at;
  }
  return Number.isFinite(oldest) ? { oldest, newest } : null;
}

/**
 * Whether a previously imported post should still be carried, given a fresh
 * read of the source it came from.
 *
 * `present` is the set of object ids the read would import *now* — after the
 * format-level refusals and after the heat check — so a post that is still up
 * but was edited into something xrend would refuse also comes out.
 */
export function isWithdrawn(
  post: { objectId: string; createdAt: number },
  window: CoveredWindow | null,
  present: ReadonlySet<string>
): boolean {
  if (!window) return false;
  if (post.createdAt < window.oldest || post.createdAt > window.newest) return false;
  return !present.has(post.objectId);
}

/**
 * HTTP status → the reason we are willing to show someone.
 *
 * `unreachable` is the transient bucket — no answer, rate limited, or the
 * server erroring — and the only one worth retrying soon. Treating a 503 as
 * `unsupported` would tell someone a working server does not speak the
 * protocol, and stop us asking it again.
 */
export function problemForStatus(status: number): SourceProblem {
  if (status === 0 || status === 408 || status === 429 || status >= 500) return 'unreachable';
  if (status === 401 || status === 403 || status === 422) return 'auth_required';
  if (status === 404 || status === 410) return 'not_found';
  return 'unsupported';
}

/** Problems worth trying again on the next round rather than backing off hard. */
export function isTransientProblem(problem: SourceProblem): boolean {
  return problem === 'unreachable';
}
