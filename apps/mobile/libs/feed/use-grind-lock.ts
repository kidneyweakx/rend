// 防捲機制. Scroll for longer than the 水豚指數 allows and the capybara appears.
//
// The accumulator lives in a ref, not in state: a scroll handler fires dozens of
// times a second and re-rendering the feed on each tick would be exactly the
// jank rule 9 exists to prevent. The only thing that crosses into React state is
// when the lock lifts — and the countdown on top of that belongs to the screen
// that draws it, not to this hook.

import {
  canDismissGrindLock,
  capybaraIndexMs,
  emptyGrindSession,
  grindUnlockAt,
  pauseGrind,
  releaseGrindLock,
  resumeGrind,
  tickGrind,
  type GrindSession,
} from '@repo/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useCapybaraIndex } from '../prefs';

export interface GrindLock {
  /** Epoch ms when 「我知道了」 starts working, or null while the feed is free. */
  unlockAt: number | null;
  /** Call from `onScroll`. Cheap: a ref write and a comparison. */
  onScrollTick: () => void;
  dismiss: () => void;
}

export function useGrindLock(): GrindLock {
  const [index] = useCapybaraIndex();
  const lockAfterMs = capybaraIndexMs(index);

  const session = useRef<GrindSession>(emptyGrindSession());
  const [unlockAt, setUnlockAt] = useState<number | null>(null);

  const onScrollTick = useCallback(() => {
    const next = tickGrind(session.current, Date.now(), lockAfterMs);
    session.current = next;
    // Only crosses into React state on the single tick that trips the lock.
    if (next.lockedAt > 0) setUnlockAt(grindUnlockAt(next));
  }, [lockAfterMs]);

  // A phone in a pocket is not scrolling. Without this the clock keeps running
  // while the app is closed and the next scroll folds all of it in at once —
  // invisible at 水豚指數 15, but at 1 the capybara would be waiting every time
  // you reopened the app.
  useEffect(() => {
    let leftAt = 0;

    const subscription = AppState.addEventListener('change', (state) => {
      const now = Date.now();

      if (state === 'active') {
        session.current = resumeGrind(session.current, leftAt === 0 ? 0 : now - leftAt);
        leftAt = 0;
        return;
      }

      // iOS emits 'inactive' then 'background'; the first one is when the user
      // actually left, so it is the one that dates the absence.
      if (leftAt === 0) {
        leftAt = now;
        session.current = pauseGrind(session.current, now);
      }
    });

    return () => subscription.remove();
  }, []);

  const dismiss = useCallback(() => {
    // The countdown on screen is the friendly version; this is the rule. A
    // frame of drift, a clock change, a re-render at the wrong moment — none of
    // them should be able to release the lock early.
    if (!canDismissGrindLock(session.current, Date.now())) return;
    session.current = releaseGrindLock(Date.now());
    setUnlockAt(null);
  }, []);

  return { unlockAt, onScrollTick, dismiss };
}
