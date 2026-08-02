import { describe, expect, test } from 'bun:test';
import {
  GRIND_IDLE_RESET_MS,
  GRIND_LOCK_HOLD_MS,
  GRIND_LOCK_MS,
  canDismissGrindLock,
  emptyGrindSession,
  isGrindLocked,
  releaseGrindLock,
  tickGrind,
} from '../src/grind';

/** Scroll every `stepMs` starting at `t0` until `totalMs` has elapsed. */
function scrollFor(totalMs: number, stepMs = 1000, t0 = 1_000_000) {
  let session = tickGrind(emptyGrindSession(), t0);
  for (let elapsed = stepMs; elapsed <= totalMs; elapsed += stepMs) {
    session = tickGrind(session, t0 + elapsed);
  }
  return session;
}

describe('tickGrind', () => {
  test('a short sitting never locks', () => {
    expect(isGrindLocked(scrollFor(5 * 60 * 1000))).toBe(false);
  });

  test('fifteen continuous minutes locks the feed', () => {
    expect(isGrindLocked(scrollFor(GRIND_LOCK_MS))).toBe(true);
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

describe('the lock', () => {
  test('cannot be dismissed immediately', () => {
    const locked = scrollFor(GRIND_LOCK_MS);
    expect(canDismissGrindLock(locked, locked.lockedAt + 1000)).toBe(false);
    expect(canDismissGrindLock(locked, locked.lockedAt + GRIND_LOCK_HOLD_MS)).toBe(true);
  });

  test('releasing it starts the next fifteen minutes from zero', () => {
    const released = releaseGrindLock(2_000_000);
    expect(released.activeMs).toBe(0);
    expect(isGrindLocked(released)).toBe(false);
  });
});
