// 訂閱 — 「幫忙付水費」. spec.md Part B (§3).
//
// Not 聯邦訂閱: that is following a fediverse source, and lives in `sources.ts`.
// This is the one paid thing xrend sells — AI softening — and the rules for
// what a subscription is worth, which both sides need to agree on.
//
// What is deliberately *not* here: anything that decides whether a given
// account is a subscriber. That is the server's call, from its own records
// (spec §3.5 rule 1). The app renders the status it is handed and never
// computes one — see invariant B7.

/** AI softens per Taipei-time month for accounts without a subscription (§3.2). */
export const AI_FREE_MONTHLY_QUOTA = 5;

/**
 * The quota month is Taipei's, same as 宵夜模式 is Taipei's night.
 *
 * Kept as a fixed offset rather than an `Intl` lookup because the month
 * boundary has to be *computed*, not just read: `resetsAt` is the instant the
 * next month starts, and Taiwan has not observed daylight saving since 1979, so
 * UTC+8 is exact.
 */
export const AI_QUOTA_TIMEZONE = 'Asia/Taipei';
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * How long a `POST /v1/soften` token can be redeemed by `POST /v1/posts`.
 *
 * Long enough to finish writing after pressing the button; short enough that a
 * token is not a standing licence. An expired one is not an error — publishing
 * falls back to the rules softener, and `softenedBy` says so.
 */
export const SOFTEN_TOKEN_TTL_MS = 15 * 60 * 1000;

/**
 * Upper bound on the token's length on the wire. It carries the softened text,
 * so it scales with `POST_MAX_LENGTH` — 420 CJK characters is ~1.3 KB of UTF-8,
 * ~1.7 KB of base64url, plus the signature.
 */
export const SOFTEN_TOKEN_MAX_LENGTH = 4096;

/** What the server stores. `grace` is a billing problem the store is still retrying. */
export const STORED_SUBSCRIPTION_STATUSES = ['active', 'grace', 'expired', 'revoked'] as const;
export type StoredSubscriptionStatus = (typeof STORED_SUBSCRIPTION_STATUSES)[number];

/** What the app is told. `none` is "never subscribed here", not a fifth store state. */
export const SUBSCRIPTION_STATUSES = ['none', ...STORED_SUBSCRIPTION_STATUSES] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const SUBSCRIPTION_ENVIRONMENTS = ['PRODUCTION', 'SANDBOX'] as const;
export type SubscriptionEnvironment = (typeof SUBSCRIPTION_ENVIRONMENTS)[number];

export function isStoredSubscriptionStatus(value: unknown): value is StoredSubscriptionStatus {
  return (STORED_SUBSCRIPTION_STATUSES as readonly unknown[]).includes(value);
}

export function isSubscriptionEnvironment(value: unknown): value is SubscriptionEnvironment {
  return (SUBSCRIPTION_ENVIRONMENTS as readonly unknown[]).includes(value);
}

/** The part of a stored subscription that decides anything. */
export interface SubscriptionRecord {
  status: StoredSubscriptionStatus;
  expiresAt: number;
  environment: SubscriptionEnvironment;
}

export interface EffectiveSubscription {
  status: SubscriptionStatus;
  /** Null when there is nothing to expire — `none`. */
  expiresAt: number | null;
  /** Whether this account gets AI softening without counting. */
  entitled: boolean;
}

/**
 * What a stored record means right now.
 *
 * Two corrections on top of the stored status, both in the direction of
 * granting less:
 *
 * - A sandbox purchase is `none` unless sandbox is explicitly allowed. A
 *   TestFlight receipt costs nobody anything, and it must not unlock the thing
 *   people pay for (invariant B6).
 * - `active` / `grace` past their expiry read as `expired`. Webhooks get lost,
 *   and a missed EXPIRATION must not turn into a free month.
 */
export function effectiveSubscription(
  record: SubscriptionRecord | null,
  now: number,
  options: { allowSandbox: boolean }
): EffectiveSubscription {
  if (!record || (record.environment === 'SANDBOX' && !options.allowSandbox)) {
    return { status: 'none', expiresAt: null, entitled: false };
  }

  const live = record.status === 'active' || record.status === 'grace';
  if (live && record.expiresAt <= now) {
    return { status: 'expired', expiresAt: record.expiresAt, entitled: false };
  }
  return { status: record.status, expiresAt: record.expiresAt, entitled: live };
}

/** `'YYYY-MM'` in Taipei time — the `ai_quota.period` key. A new month is a new row. */
export function quotaPeriod(at: Date): string {
  const local = new Date(at.getTime() + TAIPEI_OFFSET_MS);
  const month = String(local.getUTCMonth() + 1).padStart(2, '0');
  return `${local.getUTCFullYear()}-${month}`;
}

/** The instant the next Taipei month starts, as epoch ms. */
export function quotaResetsAt(at: Date): number {
  const local = new Date(at.getTime() + TAIPEI_OFFSET_MS);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - TAIPEI_OFFSET_MS;
}

export interface AiQuotaSnapshot {
  /** Null for a subscriber: there is no count, and the app shows none. */
  limit: number | null;
  used: number;
  /** Null for a subscriber, for the same reason. */
  remaining: number | null;
  resetsAt: number;
}

export function aiQuotaSnapshot(used: number, entitled: boolean, at: Date): AiQuotaSnapshot {
  const resetsAt = quotaResetsAt(at);
  if (entitled) return { limit: null, used, remaining: null, resetsAt };
  return {
    limit: AI_FREE_MONTHLY_QUOTA,
    used,
    remaining: Math.max(0, AI_FREE_MONTHLY_QUOTA - used),
    resetsAt,
  };
}
