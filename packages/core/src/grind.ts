// 防捲機制 (Anti-Grind Lock) — 15 minutes of continuous scrolling and the feed
// is replaced by a capybara telling you to go drink some water.
//
// Modelled as a pure reducer so the screen owns one small value instead of a
// timer, an accumulator and a lock flag (see rule 9 in CLAUDE.md). The feed
// screen ticks it from a scroll handler; nothing here touches React or MMKV.

/** 「連續下滑超過 15 分鐘」 */
export const GRIND_LOCK_MS = 15 * 60 * 1000;

/** A gap this long between scrolls means the session ended — the clock resets. */
export const GRIND_IDLE_RESET_MS = 90 * 1000;

/** How long the capybara stays before the feed comes back. */
export const GRIND_LOCK_HOLD_MS = 20 * 1000;

export interface GrindSession {
  /** Accumulated scrolling time in this sitting. */
  activeMs: number;
  /** Timestamp of the last scroll tick, or 0 when idle. */
  lastTickAt: number;
  /** When the lock appeared, or 0 when unlocked. */
  lockedAt: number;
}

export function emptyGrindSession(): GrindSession {
  return { activeMs: 0, lastTickAt: 0, lockedAt: 0 };
}

/**
 * Fold one scroll event into the session.
 *
 * Gaps longer than {@link GRIND_IDLE_RESET_MS} do not count as scrolling — the
 * lock is for a continuous sitting, not for opening the app twice in a day.
 */
export function tickGrind(session: GrindSession, now: number): GrindSession {
  if (session.lockedAt > 0) return session;

  const gap = session.lastTickAt === 0 ? 0 : now - session.lastTickAt;
  const counted = gap > 0 && gap <= GRIND_IDLE_RESET_MS ? gap : 0;
  const activeMs = gap > GRIND_IDLE_RESET_MS ? 0 : session.activeMs + counted;

  return {
    activeMs,
    lastTickAt: now,
    lockedAt: activeMs >= GRIND_LOCK_MS ? now : 0,
  };
}

export function isGrindLocked(session: GrindSession): boolean {
  return session.lockedAt > 0;
}

/** True once the hold has elapsed and the 「我知道了」 button should work. */
export function canDismissGrindLock(session: GrindSession, now: number): boolean {
  return session.lockedAt > 0 && now - session.lockedAt >= GRIND_LOCK_HOLD_MS;
}

/** Clearing the lock also clears the sitting — the next 15 minutes start fresh. */
export function releaseGrindLock(now: number): GrindSession {
  return { activeMs: 0, lastTickAt: now, lockedAt: 0 };
}
