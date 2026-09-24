// The only file that touches `react-native-purchases`.
//
// RevenueCat here is a store front-end and nothing more. It shows products,
// runs the App Store sheet, and syncs receipts to RevenueCat — and then the
// server is asked what this account has (`POST /v1/subscription/refresh`).
// Nothing this SDK reports locally, `CustomerInfo` included, is ever used to
// decide what the app shows or unlocks (invariant B7).

import { useEffect } from 'react';
import Purchases, { PURCHASES_ERROR_CODE, type PurchasesPackage } from 'react-native-purchases';
import { revenueCatApiKey } from './config';
import { createIdentitySync, type IdentitySync } from './identity';
import { purchaseOptions, type PurchaseOption } from './purchase-options';

const apiKey = revenueCatApiKey();

const identity: IdentitySync | null = apiKey
  ? createIdentitySync(
      {
        configure: (options) => Purchases.configure(options),
        getAppUserID: () => Purchases.getAppUserID(),
        isAnonymous: () => Purchases.isAnonymous(),
        logIn: (id) => Purchases.logIn(id),
        logOut: () => Purchases.logOut(),
      },
      apiKey
    )
  : null;

/** Whether this build can sell at all. False ⇒ no purchase UI. */
export const storeConfigured = identity !== null;

/**
 * Keep RevenueCat on the session's account.
 *
 * Mounted once, in the root navigator, so every way a session appears or goes
 * away — sign-in, sign-out, the 401 handler, account deletion — is covered by
 * the one place that already watches it.
 */
export function useRevenueCatIdentity(userId: string | null): void {
  useEffect(() => {
    void identity?.sync(userId);
  }, [userId]);
}

/** A package the screen can offer, with the SDK object needed to buy it. */
export interface StoreOffer extends PurchaseOption {
  pkg: PurchasesPackage;
}

/** The current offering's monthly and annual packages. Throws if the store cannot be asked. */
export async function loadOffers(): Promise<StoreOffer[]> {
  if (!identity) return [];
  const offerings = await Purchases.getOfferings();
  const packages = offerings.current?.availablePackages ?? [];
  const byId = new Map(packages.map((pkg) => [pkg.identifier, pkg]));
  return purchaseOptions(packages).flatMap((option) => {
    const pkg = byId.get(option.id);
    return pkg ? [{ ...option, pkg }] : [];
  });
}

export type PurchaseOutcome =
  | { kind: 'purchased' }
  | { kind: 'cancelled' }
  /** Ask to Buy and the like: the store has not charged yet. */
  | { kind: 'pending' }
  /** The store's identity could not be pinned to this account, so nothing was bought. */
  | { kind: 'identity' }
  | { kind: 'failed' };

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code: unknown }).code
    : undefined;
}

/**
 * Run the store purchase for `userId`.
 *
 * `purchased` means the store took the money — *not* that anything is
 * unlocked. The caller asks the server next.
 */
export async function purchase(userId: string, offer: StoreOffer): Promise<PurchaseOutcome> {
  if (!identity) return { kind: 'failed' };
  if (!(await identity.ensure(userId))) return { kind: 'identity' };

  try {
    await Purchases.purchasePackage(offer.pkg);
    return { kind: 'purchased' };
  } catch (error) {
    const code = codeOf(error);
    if (code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return { kind: 'cancelled' };
    if (code === PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR) return { kind: 'pending' };
    return { kind: 'failed' };
  }
}

/**
 * The store half of 還原購買: sync this Apple ID's receipts to RevenueCat under
 * this account, so that the server's refresh has something to find.
 *
 * `true` when there is no store to sync (no key) — the server refresh still
 * runs and still recovers a lost webhook. `false` only when a sync was
 * attempted and failed, or the store could not be pinned to this account.
 */
export async function restoreStorePurchases(userId: string): Promise<boolean> {
  if (!identity) return true;
  if (!(await identity.ensure(userId))) return false;
  try {
    await Purchases.restorePurchases();
    return true;
  } catch {
    return false;
  }
}

/** Apple's own manage-subscription sheet — where cancelling happens. */
export async function openManageSubscriptions(): Promise<void> {
  if (!identity) return;
  try {
    await Purchases.showManageSubscriptions();
  } catch {
    // Nothing useful to say: the system sheet either opened or it did not.
  }
}
