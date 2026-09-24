// What the subscription screen may offer. Prices come from the store verbatim;
// the purchase UI needs a store key and a session; the server's state decides
// whether there is anything to sell (spec §3.1, §3.5, invariant B7).

import { describe, expect, test } from 'bun:test';
import type { SubscriptionState } from '@repo/core';
import {
  isEntitledStatus,
  purchaseGate,
  purchaseOptions,
  type StorePackageLike,
} from './purchase-options';

function pkg(identifier: string, packageType: string, priceString: string): StorePackageLike {
  return { identifier, packageType, product: { priceString, title: identifier } };
}

const FREE_STATE: SubscriptionState = {
  status: 'none',
  expiresAt: null,
  aiQuota: { limit: 5, used: 0, remaining: 5, resetsAt: 1 },
};

describe('purchaseOptions', () => {
  test('monthly then annual, priced by the store — whatever the storefront says', () => {
    const options = purchaseOptions([
      pkg('$rc_annual', 'ANNUAL', 'US$24.99'),
      pkg('$rc_monthly', 'MONTHLY', 'US$2.49'),
    ]);
    expect(options).toEqual([
      { id: '$rc_monthly', period: 'monthly', priceString: 'US$2.49' },
      { id: '$rc_annual', period: 'annual', priceString: 'US$24.99' },
    ]);
  });

  test('packages the screen cannot label honestly are left out', () => {
    const options = purchaseOptions([
      pkg('lifetime', 'LIFETIME', 'NT$3,000'),
      pkg('custom', 'CUSTOM', 'NT$10'),
      pkg('$rc_monthly', 'MONTHLY', 'NT$75'),
    ]);
    expect(options.map((option) => option.id)).toEqual(['$rc_monthly']);
  });

  test('one per period, and never one without a price', () => {
    const options = purchaseOptions([
      pkg('a', 'MONTHLY', 'NT$75'),
      pkg('b', 'MONTHLY', 'NT$70'),
      pkg('c', 'ANNUAL', ''),
    ]);
    expect(options).toEqual([{ id: 'a', period: 'monthly', priceString: 'NT$75' }]);
  });

  test('an empty offering is an empty list, not a made-up one', () => {
    expect(purchaseOptions([])).toEqual([]);
  });
});

describe('purchaseGate', () => {
  test('offered to a signed-in, unsubscribed account on an instance with AI', () => {
    expect(purchaseGate({ state: FREE_STATE, storeConfigured: true, signedIn: true })).toEqual({
      kind: 'offer',
    });
  });

  test('no store key in this build ⇒ no purchase UI (status is still the server’s)', () => {
    expect(purchaseGate({ state: FREE_STATE, storeConfigured: false, signedIn: true })).toEqual({
      kind: 'hidden',
    });
  });

  test('no session ⇒ nothing to attach a purchase to', () => {
    expect(purchaseGate({ state: FREE_STATE, storeConfigured: true, signedIn: false })).toEqual({
      kind: 'hidden',
    });
  });

  test('not before the server has answered', () => {
    expect(purchaseGate({ state: null, storeConfigured: true, signedIn: true })).toEqual({
      kind: 'hidden',
    });
  });

  test('active and grace are already subscribed; expired and revoked can buy again', () => {
    for (const status of ['active', 'grace'] as const) {
      expect(
        purchaseGate({ state: { ...FREE_STATE, status }, storeConfigured: true, signedIn: true })
      ).toEqual({ kind: 'subscribed' });
    }
    for (const status of ['expired', 'revoked', 'none'] as const) {
      expect(
        purchaseGate({ state: { ...FREE_STATE, status }, storeConfigured: true, signedIn: true })
      ).toEqual({ kind: 'offer' });
    }
  });

  test('no AI softening on this instance ⇒ nothing is sold', () => {
    expect(
      purchaseGate({
        state: { ...FREE_STATE, aiQuota: null },
        storeConfigured: true,
        signedIn: true,
      })
    ).toEqual({ kind: 'no_ai' });
  });

  test('isEntitledStatus mirrors the server’s live statuses', () => {
    expect(isEntitledStatus('active')).toBe(true);
    expect(isEntitledStatus('grace')).toBe(true);
    expect(isEntitledStatus('none')).toBe(false);
    expect(isEntitledStatus('expired')).toBe(false);
    expect(isEntitledStatus('revoked')).toBe(false);
  });
});
