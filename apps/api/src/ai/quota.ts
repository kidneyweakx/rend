// One account's AI allowance for one request. spec.md §3.2.
//
// A subscriber's allowance never runs out and never writes a row — there is no
// count to show them, and nothing to reset. Everyone else gets
// `AI_FREE_MONTHLY_QUOTA` adopted rewrites per Taipei-time month.
//
// Whether the caller is a subscriber comes from `subscriptionFor()` over the
// session's own record. Nothing a client sends can reach `entitled`
// (invariant B7).

import { AI_FREE_MONTHLY_QUOTA, aiQuotaSnapshot, quotaPeriod, type AiQuotaSnapshot } from '@repo/core';
import { consumeQuota, readQuotaUsed } from '../storage/ai-quota';
import type { Store } from '../storage/store';
import type { AiAllowance } from './softener';

export interface AiQuota extends AiAllowance {
  /** What to tell the app, including anything this request just spent. */
  snapshot(): Promise<AiQuotaSnapshot>;
}

export function aiQuotaFor(
  store: Store,
  userId: string,
  options: { entitled: boolean; at: Date }
): AiQuota {
  const { entitled, at } = options;
  const period = quotaPeriod(at);
  // Read at most once per request: `canSpend` and `snapshot` share it, and
  // `spend` replaces it with the count SQLite returned.
  let used: number | null = null;
  const readUsed = async () => (used ??= await readQuotaUsed(store, userId, period));

  return {
    async canSpend() {
      if (entitled) return true;
      return (await readUsed()) < AI_FREE_MONTHLY_QUOTA;
    },
    async spend() {
      if (entitled) return true;
      const next = await consumeQuota(store, userId, period, AI_FREE_MONTHLY_QUOTA);
      used = next ?? AI_FREE_MONTHLY_QUOTA;
      return next !== null;
    },
    async snapshot() {
      return aiQuotaSnapshot(await readUsed(), entitled, at);
    },
  };
}
