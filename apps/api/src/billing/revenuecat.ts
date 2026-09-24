// RevenueCat — the one third party on the entitlement path. spec.md §3.5.
//
// Used instead of verifying StoreKit 2 ourselves, because that means Apple's
// JWS chain, bundle id checks and App Store Server Notifications' retry
// semantics — a large amount of security-critical code whose failure mode is
// "subscription status can be forged", written again for Android later. The
// price is a third party in the path, so it is kept in a cage:
//
//  1. Entitlement is always resolved from the *session's* userId. RevenueCat
//     answers "does this app_user_id have the entitlement" honestly; "who are
//     you" is not a question it answers. Nothing a client sends names an
//     app_user_id.
//  2. The webhook checks a shared secret in constant time. Without it anyone
//     could POST "this account subscribed".
//  3. The webhook is a push, not the source of truth — webhooks get lost.
//     `POST /v1/subscription/refresh` asks the REST API directly.
//
// Both `REVENUECAT_SECRET_KEY` and `REVENUECAT_WEBHOOK_SECRET` must be set, or
// the whole `/v1/subscription` group 404s and nobody is entitled to anything —
// the same all-or-nothing gate as federation and passkeys.

import {
  effectiveSubscription,
  type EffectiveSubscription,
  type StoredSubscriptionStatus,
  type SubscriptionEnvironment,
  type SubscriptionRecord,
} from '@repo/core';
import * as v from 'valibot';
import type { Env } from '../env';
import type { StoredSubscription } from '../storage/subscription';

const API_BASE = 'https://api.revenuecat.com/v1';
const TIMEOUT_MS = 5000;
export const DEFAULT_ENTITLEMENT = 'water_bill';

export interface RevenueCatConfig {
  secretKey: string;
  webhookSecret: string;
  entitlement: string;
  allowSandbox: boolean;
}

export function revenueCatConfig(env: Env): RevenueCatConfig | null {
  const secretKey = env.REVENUECAT_SECRET_KEY?.trim();
  const webhookSecret = env.REVENUECAT_WEBHOOK_SECRET?.trim();
  if (!secretKey || !webhookSecret) return null;
  return {
    secretKey,
    webhookSecret,
    entitlement: env.REVENUECAT_ENTITLEMENT?.trim() || DEFAULT_ENTITLEMENT,
    allowSandbox: env.REVENUECAT_ALLOW_SANDBOX?.trim() === 'true',
  };
}

/**
 * What the caller's stored subscription grants right now.
 *
 * `record` is `c.var.subscription` — the row `requireSession` already joined
 * in. With RevenueCat unconfigured nothing is granted, even if rows remain from
 * when it was: switching the feature off switches it off.
 */
export function subscriptionFor(
  env: Env,
  record: SubscriptionRecord | null,
  now: number
): EffectiveSubscription {
  const config = revenueCatConfig(env);
  return effectiveSubscription(config ? record : null, now, {
    allowSandbox: config?.allowSandbox ?? false,
  });
}

/** `fetch`'s shape, injectable so tests never reach api.revenuecat.com. */
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/* ── REST: GET /v1/subscribers/<app_user_id> ───────────────────────────────── */

const DateString = v.nullish(v.string());

const SubscriberResponseSchema = v.object({
  subscriber: v.object({
    entitlements: v.optional(
      v.record(
        v.string(),
        v.object({
          expires_date: DateString,
          grace_period_expires_date: DateString,
          product_identifier: v.string(),
        })
      ),
      {}
    ),
    subscriptions: v.optional(
      v.record(
        v.string(),
        v.object({
          is_sandbox: v.optional(v.boolean()),
          store: v.optional(v.string()),
          refunded_at: DateString,
          original_transaction_id: DateString,
          store_transaction_id: DateString,
        })
      ),
      {}
    ),
  }),
});

function parseDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

export type SubscriberLookup = { ok: true; row: StoredSubscription | null } | { ok: false };

/**
 * What RevenueCat says `userId` has, as the row we would store.
 *
 * `row: null` is a real answer — "no such entitlement" — and the caller expires
 * whatever we held. `ok: false` is "could not ask", and must not be mistaken for
 * that: a RevenueCat outage should not cancel anyone.
 *
 * `userId` is always the session's. There is no parameter through which a
 * client could name someone else.
 */
export async function fetchSubscriber(
  config: RevenueCatConfig,
  userId: string,
  fetcher: Fetcher,
  now: number
): Promise<SubscriberLookup> {
  let body: unknown;
  try {
    const response = await fetcher(`${API_BASE}/subscribers/${encodeURIComponent(userId)}`, {
      headers: { authorization: `Bearer ${config.secretKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { ok: false };
    body = await response.json();
  } catch {
    return { ok: false };
  }

  const parsed = v.safeParse(SubscriberResponseSchema, body);
  if (!parsed.success) return { ok: false };
  const { entitlements, subscriptions } = parsed.output.subscriber;

  const entitlement = entitlements[config.entitlement];
  if (!entitlement) return { ok: true, row: null };

  const subscription = subscriptions[entitlement.product_identifier];
  const expiresAt = parseDate(entitlement.expires_date);
  // No expiry is a lifetime or promotional grant, and no subscription record
  // means we cannot tell sandbox from production. xrend sells neither, so
  // rather than guess, this reads as no entitlement.
  if (expiresAt === null || !subscription) return { ok: true, row: null };

  const graceUntil = parseDate(entitlement.grace_period_expires_date);
  let status: StoredSubscriptionStatus;
  let until = expiresAt;
  if (subscription.refunded_at) {
    status = 'revoked';
  } else if (graceUntil !== null && graceUntil > now) {
    // A billing problem the store is still retrying. RevenueCat may or may not
    // have already stretched `expires_date` to cover it, so take the later.
    status = 'grace';
    until = Math.max(expiresAt, graceUntil);
  } else {
    status = expiresAt > now ? 'active' : 'expired';
  }

  return {
    ok: true,
    row: {
      userId,
      status,
      entitlement: config.entitlement,
      productId: entitlement.product_identifier,
      store: (subscription.store ?? 'unknown').toUpperCase(),
      // The REST v1 subscriber object does not reliably carry the original
      // transaction id. Anything stable per subscription serves the UNIQUE
      // column's purpose, and the next webhook overwrites it with the real one.
      originalTxnId:
        subscription.original_transaction_id ??
        subscription.store_transaction_id ??
        `revenuecat:${userId}:${entitlement.product_identifier}`,
      expiresAt: until,
      environment: subscription.is_sandbox === false ? 'PRODUCTION' : 'SANDBOX',
      updatedAt: now,
    },
  };
}

/* ── Webhook events ─────────────────────────────────────────────────────────── */

/**
 * Only what we read. RevenueCat sends a great deal more, and adds fields
 * without notice — `v.object` drops the rest rather than rejecting them.
 */
export const WebhookBodySchema = v.object({
  event: v.object({
    type: v.string(),
    app_user_id: v.nullish(v.string()),
    product_id: v.nullish(v.string()),
    entitlement_id: v.nullish(v.string()),
    entitlement_ids: v.nullish(v.array(v.string())),
    original_transaction_id: v.nullish(v.string()),
    expiration_at_ms: v.nullish(v.number()),
    grace_period_expiration_at_ms: v.nullish(v.number()),
    event_timestamp_ms: v.nullish(v.number()),
    environment: v.nullish(v.string()),
    store: v.nullish(v.string()),
    cancel_reason: v.nullish(v.string()),
    transferred_from: v.nullish(v.array(v.string())),
    transferred_to: v.nullish(v.array(v.string())),
  }),
});

export type WebhookEvent = v.InferOutput<typeof WebhookBodySchema>['event'];

export type EventAction =
  | { kind: 'put'; row: StoredSubscription }
  | { kind: 'transfer'; from: string[]; to: string[]; at: number }
  | { kind: 'ignore'; reason: string };

/**
 * The stored status an event leaves behind, or `null` for an event type that
 * does not change entitlement.
 *
 * CANCELLATION usually means auto-renew was switched off: paid through
 * `expiration_at_ms`, still active until then. RevenueCat also reports a store
 * refund as a CANCELLATION with `cancel_reason: CUSTOMER_SUPPORT`, which is
 * revoked immediately — the same as REFUND.
 */
function statusAfter(event: WebhookEvent): StoredSubscriptionStatus | null {
  switch (event.type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'PRODUCT_CHANGE':
    case 'UNCANCELLATION':
    case 'SUBSCRIPTION_EXTENDED':
      return 'active';
    case 'CANCELLATION':
      return event.cancel_reason === 'CUSTOMER_SUPPORT' ? 'revoked' : 'active';
    case 'REFUND':
      return 'revoked';
    case 'BILLING_ISSUE':
      return 'grace';
    case 'EXPIRATION':
      return 'expired';
    default:
      return null;
  }
}

function environmentOf(value: string | null | undefined): SubscriptionEnvironment | null {
  return value === 'PRODUCTION' || value === 'SANDBOX' ? value : null;
}

export function interpretEvent(
  config: RevenueCatConfig,
  event: WebhookEvent,
  now: number
): EventAction {
  const at = event.event_timestamp_ms ?? now;

  if (event.type === 'TRANSFER') {
    const from = event.transferred_from ?? [];
    if (from.length === 0) return { kind: 'ignore', reason: 'transfer_without_source' };
    return { kind: 'transfer', from, to: event.transferred_to ?? [], at };
  }

  const status = statusAfter(event);
  if (!status) return { kind: 'ignore', reason: `unhandled_${event.type.toLowerCase()}` };

  const entitlements = event.entitlement_ids ?? (event.entitlement_id ? [event.entitlement_id] : []);
  if (!entitlements.includes(config.entitlement)) {
    return { kind: 'ignore', reason: 'other_entitlement' };
  }

  const environment = environmentOf(event.environment);
  // A billing issue carries the grace period's end when the store grants one;
  // without one the subscription is already past its expiry, and
  // `effectiveSubscription()` reads it as expired.
  const expiresAt =
    status === 'grace'
      ? (event.grace_period_expiration_at_ms ?? event.expiration_at_ms)
      : event.expiration_at_ms;
  if (
    !event.app_user_id ||
    !event.product_id ||
    !event.original_transaction_id ||
    typeof expiresAt !== 'number' ||
    !environment
  ) {
    return { kind: 'ignore', reason: 'incomplete_event' };
  }

  return {
    kind: 'put',
    row: {
      userId: event.app_user_id,
      status,
      entitlement: config.entitlement,
      productId: event.product_id,
      store: event.store ?? 'UNKNOWN',
      originalTxnId: event.original_transaction_id,
      expiresAt,
      environment,
      updatedAt: at,
    },
  };
}
