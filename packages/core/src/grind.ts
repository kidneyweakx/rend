// 防捲機制 (Anti-Grind Lock) — scroll for long enough and the feed is replaced
// by a capybara telling you to go drink some water.
//
// Modelled as a pure reducer so the screen owns one small value instead of a
// timer, an accumulator and a lock flag (see rule 9 in CLAUDE.md). The feed
// screen ticks it from a scroll handler; nothing here touches React or MMKV.

/**
 * 水豚指數 — how many minutes of a sitting you get before the capybara turns up.
 *
 * There is no `0` and no `off`. 30 is the loosest setting, not a way to switch
 * the thing off: a feed you cannot put down is the exact thing this app exists
 * to be the opposite of, and a toggle labelled 「關閉」 would be us building the
 * escape hatch ourselves.
 */
export const CAPYBARA_INDEX_MINUTES = [1, 5, 15, 30] as const;

export type CapybaraIndex = (typeof CAPYBARA_INDEX_MINUTES)[number];

export const DEFAULT_CAPYBARA_INDEX: CapybaraIndex = 15;

export function isCapybaraIndex(value: unknown): value is CapybaraIndex {
  return (CAPYBARA_INDEX_MINUTES as readonly unknown[]).includes(value);
}

/**
 * Coerce whatever came back from storage.
 *
 * Falls back rather than throwing: a value written by an older build is a
 * normal thing to find, not an error.
 */
export function toCapybaraIndex(value: unknown): CapybaraIndex {
  return isCapybaraIndex(value) ? value : DEFAULT_CAPYBARA_INDEX;
}

export function capybaraIndexMs(index: CapybaraIndex): number {
  return index * 60 * 1000;
}

/** 「連續下滑超過 15 分鐘」 — the default 水豚指數, in milliseconds. */
export const GRIND_LOCK_MS = capybaraIndexMs(DEFAULT_CAPYBARA_INDEX);

/** A gap this long between scrolls means the session ended — the clock resets. */
export const GRIND_IDLE_RESET_MS = 90 * 1000;

/** How long the capybara stays before the feed comes back. */
export const GRIND_LOCK_HOLD_MS = 60 * 1000;

export interface GrindSession {
  /** Accumulated scrolling time in this sitting. */
  activeMs: number;
  /** Timestamp of the last scroll tick, or 0 when the clock is stopped. */
  lastTickAt: number;
  /** When the lock appeared, or 0 when unlocked. */
  lockedAt: number;
}

export function emptyGrindSession(): GrindSession {
  return { activeMs: 0, lastTickAt: 0, lockedAt: 0 };
}

/**
 * Fold the time since the last tick into the sitting.
 *
 * A gap longer than {@link GRIND_IDLE_RESET_MS} is not scrolling — the sitting
 * ended and this is a new one, so the accumulator goes back to zero.
 */
function accumulate(session: GrindSession, now: number): number {
  const gap = session.lastTickAt === 0 ? 0 : now - session.lastTickAt;
  if (gap > GRIND_IDLE_RESET_MS) return 0;
  return session.activeMs + Math.max(gap, 0);
}

/**
 * Fold one scroll event into the session.
 *
 * `lockAfterMs` comes from the user's 水豚指數 — pass
 * `capybaraIndexMs(index)`. It is a parameter rather than part of the session
 * because it is a preference, not state: changing it mid-sitting should apply
 * on the very next tick without resetting what you have already scrolled.
 */
export function tickGrind(
  session: GrindSession,
  now: number,
  lockAfterMs: number = GRIND_LOCK_MS
): GrindSession {
  if (session.lockedAt > 0) return session;

  const activeMs = accumulate(session, now);

  return {
    activeMs,
    lastTickAt: now,
    lockedAt: activeMs >= lockAfterMs ? now : 0,
  };
}

/**
 * The app left the foreground — fold what really elapsed, then stop the clock.
 *
 * Without this the accumulator keeps running while the phone is in a pocket,
 * and the next scroll after coming back folds all of it in. At 水豚指數 15 that
 * is invisible; at 1 it means the capybara is waiting every single time you
 * reopen the app, which is a claim about scrolling you did not do.
 *
 * Deliberately cannot lock: a capybara nobody is looking at has told nobody to
 * go and drink water.
 */
export function pauseGrind(session: GrindSession, now: number): GrindSession {
  if (session.lockedAt > 0) return session;
  return { activeMs: accumulate(session, now), lastTickAt: 0, lockedAt: 0 };
}

/**
 * Back in the foreground after `awayMs`.
 *
 * Same threshold as an idle gap, for the same reason: glancing at a
 * notification is still one sitting, going to lunch is not.
 */
export function resumeGrind(session: GrindSession, awayMs: number): GrindSession {
  if (session.lockedAt > 0) return session;
  return awayMs > GRIND_IDLE_RESET_MS ? emptyGrindSession() : session;
}

export function isGrindLocked(session: GrindSession): boolean {
  return session.lockedAt > 0;
}

/** When the 「我知道了」 button starts working, or 0 while the feed is free. */
export function grindUnlockAt(session: GrindSession): number {
  return session.lockedAt === 0 ? 0 : session.lockedAt + GRIND_LOCK_HOLD_MS;
}

/** How much of the hold is left. 0 both when unlocked and when it has elapsed. */
export function grindHoldRemainingMs(session: GrindSession, now: number): number {
  if (session.lockedAt === 0) return 0;
  return Math.max(0, grindUnlockAt(session) - now);
}

/** True once the hold has elapsed and the 「我知道了」 button should work. */
export function canDismissGrindLock(session: GrindSession, now: number): boolean {
  return session.lockedAt > 0 && grindHoldRemainingMs(session, now) === 0;
}

/** Clearing the lock also clears the sitting — the next one starts from zero. */
export function releaseGrindLock(now: number): GrindSession {
  return { activeMs: 0, lastTickAt: now, lockedAt: 0 };
}
