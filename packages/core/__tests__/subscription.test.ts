import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
  CreatePostInputSchema,
  SoftenInputSchema,
  SoftenResponseSchema,
  SubscriptionStateSchema,
} from '../src/schemas';
import {
  AI_FREE_MONTHLY_QUOTA,
  aiQuotaSnapshot,
  effectiveSubscription,
  quotaPeriod,
  quotaResetsAt,
  type SubscriptionRecord,
} from '../src/subscription';
import { soften } from '../src/soften';

const NOW = Date.parse('2026-09-15T06:00:00Z');

describe('the quota month is Taipei time', () => {
  test('16:00 UTC on the last day of the month is already next month in Taipei', () => {
    expect(quotaPeriod(new Date('2026-09-30T15:59:59Z'))).toBe('2026-09');
    expect(quotaPeriod(new Date('2026-09-30T16:00:00Z'))).toBe('2026-10');
  });

  test('the year rolls over at Taipei midnight, not UTC midnight', () => {
    expect(quotaPeriod(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01');
  });

  test('resetsAt is the instant the next Taipei month starts', () => {
    expect(quotaResetsAt(new Date('2026-09-15T06:00:00Z'))).toBe(Date.parse('2026-09-30T16:00:00Z'));
    expect(quotaResetsAt(new Date('2026-12-20T00:00:00Z'))).toBe(Date.parse('2026-12-31T16:00:00Z'));
    // A moment that is already October in Taipei resets at the end of October.
    expect(quotaResetsAt(new Date('2026-09-30T16:00:00Z'))).toBe(Date.parse('2026-10-31T16:00:00Z'));
  });
});

describe('aiQuotaSnapshot', () => {
  test('counts down from the free quota and never goes negative', () => {
    const at = new Date(NOW);
    expect(aiQuotaSnapshot(0, false, at)).toMatchObject({ limit: AI_FREE_MONTHLY_QUOTA, remaining: 5 });
    expect(aiQuotaSnapshot(5, false, at).remaining).toBe(0);
    expect(aiQuotaSnapshot(9, false, at).remaining).toBe(0);
  });

  test('a subscriber has no count to show', () => {
    expect(aiQuotaSnapshot(2, true, new Date(NOW))).toMatchObject({ limit: null, remaining: null });
  });
});

describe('effectiveSubscription', () => {
  const record = (overrides: Partial<SubscriptionRecord> = {}): SubscriptionRecord => ({
    status: 'active',
    expiresAt: NOW + 86_400_000,
    environment: 'PRODUCTION',
    ...overrides,
  });

  test('no record is none', () => {
    expect(effectiveSubscription(null, NOW, { allowSandbox: false })).toEqual({
      status: 'none',
      expiresAt: null,
      entitled: false,
    });
  });

  test('active and grace are entitled until they expire', () => {
    expect(effectiveSubscription(record(), NOW, { allowSandbox: false }).entitled).toBe(true);
    expect(effectiveSubscription(record({ status: 'grace' }), NOW, { allowSandbox: false })).toMatchObject({
      status: 'grace',
      entitled: true,
    });
  });

  test('a missed EXPIRATION does not become a free month', () => {
    expect(effectiveSubscription(record({ expiresAt: NOW - 1 }), NOW, { allowSandbox: false })).toMatchObject({
      status: 'expired',
      entitled: false,
    });
  });

  test('revoked stays revoked even before its expiry', () => {
    expect(effectiveSubscription(record({ status: 'revoked' }), NOW, { allowSandbox: false })).toMatchObject({
      status: 'revoked',
      entitled: false,
    });
  });

  test('sandbox is none unless sandbox is explicitly allowed', () => {
    const sandbox = record({ environment: 'SANDBOX' });
    expect(effectiveSubscription(sandbox, NOW, { allowSandbox: false })).toMatchObject({
      status: 'none',
      entitled: false,
    });
    expect(effectiveSubscription(sandbox, NOW, { allowSandbox: true }).entitled).toBe(true);
  });
});

describe('wire schemas', () => {
  test('useAi is off unless asked for', () => {
    expect(v.parse(SoftenInputSchema, { text: '你好' }).useAi).toBe(false);
  });

  test('softenToken is optional and bounded', () => {
    const base = { text: '你好', category: 'soft_daily' };
    expect(v.parse(CreatePostInputSchema, base).softenToken).toBeUndefined();
    expect(v.safeParse(CreatePostInputSchema, { ...base, softenToken: 'x'.repeat(5000) }).success).toBe(false);
  });

  test('a soften response is still a SoftenResult for older clients', () => {
    const response = { ...soften('今天好累'), quota: aiQuotaSnapshot(1, false, new Date(NOW)) };
    expect(v.safeParse(SoftenResponseSchema, response).success).toBe(true);
  });

  test('aiQuota is null, not zero, when the instance has no AI', () => {
    expect(
      v.safeParse(SubscriptionStateSchema, { status: 'none', expiresAt: null, aiQuota: null }).success
    ).toBe(true);
  });
});
