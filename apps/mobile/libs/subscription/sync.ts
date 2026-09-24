// Asking the server about 訂閱, and remembering its answer.
//
// The server is the only authority on what this account has (invariant B7).
// Every answer lands in the cache in `store.ts`, which the Settings row and the
// subscription screen both read reactively — so there is one copy, not one per
// screen that fetched it.

import { useEffect } from 'react';
import { fetchSubscriptionState, refreshSubscription } from '../api/xrend';
import { readSubscriptionSync, rememberSubscription } from './store';

/** `GET /v1/subscription` into the cache. Throws on failure; a 404 is stored as absent. */
export async function loadSubscription(userId: string, signal?: AbortSignal): Promise<void> {
  const state = await fetchSubscriptionState(signal);
  if (signal?.aborted) return;
  rememberSubscription(userId, state);
}

export type ReconcileResult = 'ok' | 'absent' | 'unreachable';

/**
 * `POST /v1/subscription/refresh`, then the full state again for the quota.
 *
 * `unreachable` is its own answer, not "you have nothing": the server says 502
 * when it could not ask RevenueCat, and nothing is cancelled over an outage.
 */
export async function reconcileWithServer(userId: string): Promise<ReconcileResult> {
  let refreshed;
  try {
    refreshed = await refreshSubscription();
  } catch {
    return 'unreachable';
  }
  if (refreshed === null) {
    rememberSubscription(userId, null);
    return 'absent';
  }

  try {
    await loadSubscription(userId);
  } catch {
    // The refresh answered; only the follow-up read failed. Keep its status
    // and expiry over the old ones rather than showing a stale status.
    const known = readSubscriptionSync(userId);
    if (known.kind === 'known') {
      rememberSubscription(userId, { ...known.state, ...refreshed });
    }
  }
  return 'ok';
}

/** Accounts whose availability was already asked about in this process. */
const probed = new Set<string>();

/**
 * Settings asks, once per launch per account, whether this instance sells
 * anything — so its row can appear or stay hidden. Silent: a failure keeps
 * whatever was known, and an unknown instance shows no row.
 */
export function useSubscriptionProbe(userId: string | null): void {
  useEffect(() => {
    if (!userId || probed.has(userId)) return;
    probed.add(userId);
    const controller = new AbortController();
    loadSubscription(userId, controller.signal).catch(() => {
      // Let the next visit try again.
      probed.delete(userId);
    });
    return () => controller.abort();
  }, [userId]);
}
