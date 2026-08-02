// 防捲機制. Fifteen minutes of continuous scrolling and the capybara appears.
//
// The accumulator lives in a ref, not in state: a scroll handler fires dozens of
// times a second and re-rendering the feed on each tick would be exactly the
// jank rule 9 exists to prevent. Only the boolean anyone actually renders — is
// the lock up — is React state.

import {
  canDismissGrindLock,
  emptyGrindSession,
  releaseGrindLock,
  tickGrind,
  type GrindSession,
} from '@repo/core';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface GrindLock {
  locked: boolean;
  /** True once the hold has elapsed and 「我知道了」 should work. */
  dismissible: boolean;
  /** Call from `onScroll`. Cheap: a ref write and a comparison. */
  onScrollTick: () => void;
  dismiss: () => void;
}

export function useGrindLock(): GrindLock {
  const session = useRef<GrindSession>(emptyGrindSession());
  const [locked, setLocked] = useState(false);
  const [dismissible, setDismissible] = useState(false);

  const onScrollTick = useCallback(() => {
    const next = tickGrind(session.current, Date.now());
    session.current = next;
    // Only crosses into React state on the single tick that trips the lock.
    if (next.lockedAt > 0) setLocked(true);
  }, []);

  useEffect(() => {
    if (!locked) return;
    setDismissible(false);

    const timer = setInterval(() => {
      if (canDismissGrindLock(session.current, Date.now())) {
        setDismissible(true);
        clearInterval(timer);
      }
    }, 500);

    return () => clearInterval(timer);
  }, [locked]);

  const dismiss = useCallback(() => {
    session.current = releaseGrindLock(Date.now());
    setLocked(false);
    setDismissible(false);
  }, []);

  return { locked, dismissible, onScrollTick, dismiss };
}
