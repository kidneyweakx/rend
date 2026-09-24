// What the subscription screen may offer, as pure rules.
//
// Prices are never written here. NT$75 / NT$750 are what spec §3.1 asks App
// Store Connect to be set to; what a buyer is actually charged is whatever the
// store says, in their storefront's currency, and that string is the only one
// the screen shows.

import type { SubscriptionState, SubscriptionStatus } from '@repo/core';

/** The shape of a RevenueCat package this module needs — kept structural so tests need no SDK. */
export interface StorePackageLike {
  identifier: string;
  /** RevenueCat's `PACKAGE_TYPE`: `'MONTHLY'`, `'ANNUAL'`, … */
  packageType: string;
  product: { priceString: string; title: string };
}

export type PurchasePeriod = 'monthly' | 'annual';

export interface PurchaseOption {
  /** The package identifier — what gets handed back to the SDK to buy. */
  id: string;
  period: PurchasePeriod;
  /** From the store, verbatim. */
  priceString: string;
}

const PERIOD_OF: Record<string, PurchasePeriod | undefined> = {
  MONTHLY: 'monthly',
  ANNUAL: 'annual',
};

const ORDER: Record<PurchasePeriod, number> = { monthly: 0, annual: 1 };

/**
 * The packages the screen can describe honestly: monthly and annual, in that
 * order, one of each.
 *
 * Anything else in the offering — a custom package, a lifetime one — is left
 * out rather than labelled with a guess. §3.1 prices a month and a year; if the
 * dashboard grows something else, the screen should grow a real label for it.
 */
export function purchaseOptions(packages: readonly StorePackageLike[]): PurchaseOption[] {
  const seen = new Set<PurchasePeriod>();
  const options: PurchaseOption[] = [];
  for (const pkg of packages) {
    const period = PERIOD_OF[pkg.packageType];
    if (!period || seen.has(period) || !pkg.product.priceString) continue;
    seen.add(period);
    options.push({ id: pkg.identifier, period, priceString: pkg.product.priceString });
  }
  return options.sort((a, b) => ORDER[a.period] - ORDER[b.period]);
}

/** Statuses under which the account already has what is for sale. */
export function isEntitledStatus(status: SubscriptionStatus): boolean {
  return status === 'active' || status === 'grace';
}

export interface PurchaseGateInput {
  /** The server's answer, or null while we do not have one. */
  state: SubscriptionState | null;
  /** A RevenueCat public key is configured for this build and platform. */
  storeConfigured: boolean;
  signedIn: boolean;
}

export type PurchaseGate =
  | { kind: 'offer' }
  /** Nothing to show: no key in this build, or no account to attach a purchase to. */
  | { kind: 'hidden' }
  | { kind: 'subscribed' }
  /**
   * The instance takes subscriptions but has no AI softening configured.
   * The one thing being sold does not exist here, so it is not sold — charging
   * for it would be charging for nothing (§3.2's reasoning, one level up).
   */
  | { kind: 'no_ai' };

/**
 * Whether the purchase buttons are drawn.
 *
 * - No store key ⇒ hidden. Status and quota are still shown: they come from
 *   the server, not the store.
 * - No session ⇒ hidden. A purchase has to land on an xrend account, and
 *   RevenueCat must never mint an anonymous id to hold one (§3.5).
 * - Not until the server has answered: whether to sell depends on its state.
 */
export function purchaseGate({ state, storeConfigured, signedIn }: PurchaseGateInput): PurchaseGate {
  if (!storeConfigured || !signedIn || state === null) return { kind: 'hidden' };
  if (isEntitledStatus(state.status)) return { kind: 'subscribed' };
  if (state.aiQuota === null) return { kind: 'no_ai' };
  return { kind: 'offer' };
}
