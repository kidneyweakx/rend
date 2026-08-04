import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { useGuest } from './use-guest';

export interface WriteGate {
  /** True when there is an account behind this device. */
  canWrite: boolean;
  /**
   * Call at the top of any write handler. Returns true to proceed; returns
   * false and sends a guest to sign in.
   */
  requireAccount: () => boolean;
}

/**
 * The one gate in front of posting, reacting, reporting and blocking.
 *
 * Guests keep seeing all of those controls — hiding them would leave someone
 * browsing with no idea what an account is for. Tapping one is what asks for
 * the account, which is also the moment the answer is obviously worth it.
 *
 * Sign-in is *pushed* rather than swapped in. While `session` is null and the
 * guest flag is set, both `Stack.Protected` groups in the root layout are
 * active, so the sign-in screen sits on top of the tabs and dismissing it
 * returns to the same scroll position. Clearing the guest flag here instead
 * would tear the feed down mid-gesture to show the same screen.
 */
export function useCanWrite(): WriteGate {
  const router = useRouter();
  const guest = useGuest();

  const requireAccount = useCallback(() => {
    if (!guest) return true;
    hapticsBridge.warning();
    router.push('/sign-in');
    return false;
  }, [guest, router]);

  return { canWrite: !guest, requireAccount };
}
