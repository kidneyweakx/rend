import { describe, expect, test } from 'bun:test';
import {
  CAPYBARA_INDEX_MINUTES,
  DEFAULT_CAPYBARA_INDEX,
  GRIND_IDLE_RESET_MS,
  GRIND_LOCK_HOLD_MS,
  GRIND_LOCK_MS,
  canDismissGrindLock,
  capybaraIndexMs,
  emptyGrindSession,
  grindHoldRemainingMs,
  grindUnlockAt,
  isCapybaraIndex,
  isGrindLocked,
  pauseGrind,
  releaseGrindLock,
  resumeGrind,
  tickGrind,
  toCapybaraIndex,
} from '../src/grind';

/** Scroll every `stepMs` starting at `t0` until `totalMs` has elapsed. */
function scrollFor(totalMs: number, stepMs = 1000, t0 = 1_000_000, lockAfterMs?: number) {
  let session = tickGrind(emptyGrindSession(), t0, lockAfterMs);
  for (let elapsed = stepMs; elapsed <= totalMs; elapsed += stepMs) {
    session = tickGrind(session, t0 + elapsed, lockAfterMs);
  }
  return session;
}

describe('水豚指數', () => {
  test('has no way to switch the capybara off', () => {
    expect(CAPYBARA_INDEX_MINUTES.every((minutes) => minutes > 0)).toBe(true);
    expect(Math.max(...CAPYBARA_INDEX_MINUTES)).toBe(30);
  });

  test('the default is the fifteen minutes the app shipped with', () => {
    expect(capybaraIndexMs(DEFAULT_CAPYBARA_INDEX)).toBe(GRIND_LOCK_MS);
  });

  test('a value from an older build falls back instead of throwing', () => {
    expect(toCapybaraIndex(5)).toBe(5);
    expect(toCapybaraIndex(7)).toBe(DEFAULT_CAPYBARA_INDEX);
    expect(toCapybaraIndex(undefined)).toBe(DEFAULT_CAPYBARA_INDEX);
    expect(toCapybaraIndex('15')).toBe(DEFAULT_CAPYBARA_INDEX);
    expect(isCapybaraIndex(0)).toBe(false);
  });
});

describe('tickGrind', () => {
  test('a short sitting never locks', () => {
    expect(isGrindLocked(scrollFor(5 * 60 * 1000))).toBe(false);
  });

  test('fifteen continuous minutes locks the feed', () => {
    expect(isGrindLocked(scrollFor(GRIND_LOCK_MS))).toBe(true);
  });

  test('a stricter 水豚指數 locks sooner, a looser one later', () => {
    const oneMinute = capybaraIndexMs(1);
    expect(isGrindLocked(scrollFor(oneMinute, 1000, 1_000_000, oneMinute))).toBe(true);

    const halfHour = capybaraIndexMs(30);
    expect(isGrindLocked(scrollFor(GRIND_LOCK_MS, 1000, 1_000_000, halfHour))).toBe(false);
  });

  test('a long pause resets the sitting instead of accumulating', () => {
    const t0 = 1_000_000;
    let session = scrollFor(14 * 60 * 1000, 1000, t0);
    expect(isGrindLocked(session)).toBe(false);

    // Come back an hour later and scroll another 14 minutes.
    session = tickGrind(session, t0 + 14 * 60 * 1000 + 60 * 60 * 1000);
    expect(session.activeMs).toBe(0);
    expect(isGrindLocked(session)).toBe(false);
  });

  test('a gap exactly at the idle threshold still counts as one sitting', () => {
    const t0 = 1_000_000;
    let session = tickGrind(emptyGrindSession(), t0);
    session = tickGrind(session, t0 + GRIND_IDLE_RESET_MS);
    expect(session.activeMs).toBe(GRIND_IDLE_RESET_MS);
  });

  test('ticking while locked changes nothing — the capybara stays', () => {
    const locked = scrollFor(GRIND_LOCK_MS);
    expect(tickGrind(locked, locked.lockedAt + 5000)).toEqual(locked);
  });
});

describe('backgrounding the app', () => {
  test('does not count as scrolling', () => {
    const t0 = 1_000_000;
    const session = scrollFor(30 * 1000, 1000, t0);
    const paused = pauseGrind(session, t0 + 30 * 1000);

    // Gone for a minute, then one scroll on the way back in.
    const back = tickGrind(resumeGrind(paused, 60 * 1000), t0 + 90 * 1000, capybaraIndexMs(1));

    expect(back.activeMs).toBe(30 * 1000);
    expect(isGrindLocked(back)).toBe(false);
  });

  test('never puts the capybara up while nobody is looking', () => {
    const t0 = 1_000_000;
    const session = scrollFor(59 * 1000, 1000, t0);
    expect(isGrindLocked(pauseGrind(session, t0 + 10 * 60 * 1000))).toBe(false);
  });

  test('a long absence ends the sitting, a glance at a notification does not', () => {
    const t0 = 1_000_000;
    const paused = pauseGrind(scrollFor(10 * 60 * 1000, 1000, t0), t0 + 10 * 60 * 1000);

    expect(resumeGrind(paused, 20 * 1000).activeMs).toBe(10 * 60 * 1000);
    expect(resumeGrind(paused, GRIND_IDLE_RESET_MS + 1).activeMs).toBe(0);
  });

  test('leaves a lock that is already up alone', () => {
    const locked = scrollFor(GRIND_LOCK_MS);
    expect(pauseGrind(locked, locked.lockedAt + 5000)).toEqual(locked);
    expect(resumeGrind(locked, 60 * 60 * 1000)).toEqual(locked);
  });
});

describe('the lock', () => {
  test('holds for a full minute', () => {
    const locked = scrollFor(GRIND_LOCK_MS);
    expect(GRIND_LOCK_HOLD_MS).toBe(60 * 1000);
    expect(grindUnlockAt(locked)).toBe(locked.lockedAt + GRIND_LOCK_HOLD_MS);
    expect(grindUnlockAt(emptyGrindSession())).toBe(0);
  });

  test('cannot be dismissed immediately', () => {
    const locked = scrollFor(GRIND_LOCK_MS);
    expect(canDismissGrindLock(locked, locked.lockedAt + 1000)).toBe(false);
    expect(canDismissGrindLock(locked, locked.lockedAt + GRIND_LOCK_HOLD_MS)).toBe(true);
  });

  test('counts down to zero and stops there', () => {
    const locked = scrollFor(GRIND_LOCK_MS);
    expect(grindHoldRemainingMs(locked, locked.lockedAt)).toBe(GRIND_LOCK_HOLD_MS);
    expect(grindHoldRemainingMs(locked, locked.lockedAt + 40 * 1000)).toBe(20 * 1000);
    expect(grindHoldRemainingMs(locked, locked.lockedAt + 10 * 60 * 1000)).toBe(0);
    expect(grindHoldRemainingMs(emptyGrindSession(), 2_000_000)).toBe(0);
  });

  test('releasing it starts the next sitting from zero', () => {
    const released = releaseGrindLock(2_000_000);
    expect(released.activeMs).toBe(0);
    expect(isGrindLocked(released)).toBe(false);
  });
});
