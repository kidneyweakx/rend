// 訂閱（幫忙付水費）: the RevenueCat webhook, refresh, and GET /v1/subscription.
//
// spec.md §3.7:
//
//   B6  a SANDBOX purchase does not unlock production
//   B7  subscription state is decided by the server alone
//   B8  TRANSFER moves the entitlement instead of stranding it
//   B9  a webhook without the right secret is always refused
//
// RevenueCat's REST API is an injected fetch here; nothing leaves the process.

import { SubscriptionRefreshResponseSchema, SubscriptionStateSchema } from '@repo/core';
import type { SubscriptionState } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings, Env } from '../src/env';
import type { Fetcher } from '../src/billing/revenuecat';
import { ApiError, errorBody } from '../src/http';
import { subscriptionRoutesWith } from '../src/routes/subscription';
import { issueToken } from '../src/session';
import { getSubscription } from '../src/storage/subscription';
import { createUser, deleteUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SECRET = 'test-session-secret';
const WEBHOOK_SECRET = 'whsec_revenuecat_test';
const NOW = Date.now();
const DAY = 86_400_000;

let store: ReturnType<typeof createFakeStore>;
let revenueCatCalls: string[];
let subscriberResponse: () => Response;

const stubFetch: Fetcher = async (input) => {
  revenueCatCalls.push(input);
  return subscriberResponse();
};

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/v1/subscription', subscriptionRoutesWith({ fetch: stubFetch }));
  return instance;
}

const env = (overrides: Partial<Env> = {}): Env =>
  ({
    XREND_BUCKET: store.bucket,
    XREND_DB: store.db,
    SESSION_SECRET: SECRET,
    REVENUECAT_SECRET_KEY: 'sk_test',
    REVENUECAT_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...overrides,
  }) as Env;

async function sessionFor(userId: string): Promise<string> {
  await createUser(store, NOW, userId);
  return issueToken(SECRET, userId, 0);
}

function event(type: string, overrides: Record<string, unknown> = {}) {
  return {
    api_version: '1.0',
    event: {
      id: crypto.randomUUID(),
      type,
      app_user_id: 'u_a',
      original_app_user_id: 'u_a',
      product_id: 'water_bill_monthly',
      entitlement_ids: ['water_bill'],
      original_transaction_id: 'txn_1',
      expiration_at_ms: NOW + 30 * DAY,
      event_timestamp_ms: NOW,
      environment: 'PRODUCTION',
      store: 'APP_STORE',
      period_type: 'NORMAL',
      ...overrides,
    },
  };
}

function notify(body: unknown, authorization: string | null = WEBHOOK_SECRET, bindings = env()) {
  return app().request(
    '/v1/subscription/notifications',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorization === null ? {} : { authorization }),
      },
      body: JSON.stringify(body),
    },
    bindings
  );
}

function get(token: string, bindings = env()) {
  return app().request('/v1/subscription', { headers: { authorization: `Bearer ${token}` } }, bindings);
}

async function stateOf(token: string, bindings = env()): Promise<SubscriptionState> {
  const response = await get(token, bindings);
  expect(response.status).toBe(200);
  return v.parse(SubscriptionStateSchema, await response.json());
}

function refresh(token: string, body: unknown = {}, bindings = env()) {
  return app().request(
    '/v1/subscription/refresh',
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    bindings
  );
}

/** A RevenueCat `GET /v1/subscribers/<id>` body. */
function subscriber(options: {
  expires?: number;
  sandbox?: boolean;
  entitlement?: string;
  refunded?: boolean;
  grace?: number;
} = {}) {
  const { expires = NOW + 30 * DAY, sandbox = false, entitlement = 'water_bill' } = options;
  return Response.json({
    request_date_ms: NOW,
    subscriber: {
      original_app_user_id: 'ignored',
      entitlements: {
        [entitlement]: {
          expires_date: new Date(expires).toISOString(),
          grace_period_expires_date: options.grace ? new Date(options.grace).toISOString() : null,
          product_identifier: 'water_bill_monthly',
          purchase_date: new Date(NOW - DAY).toISOString(),
        },
      },
      subscriptions: {
        water_bill_monthly: {
          expires_date: new Date(expires).toISOString(),
          is_sandbox: sandbox,
          store: 'app_store',
          refunded_at: options.refunded ? new Date(NOW).toISOString() : null,
          original_transaction_id: 'txn_rest',
          unsubscribe_detected_at: null,
          billing_issues_detected_at: null,
        },
      },
    },
  });
}

beforeEach(() => {
  store = createFakeStore();
  revenueCatCalls = [];
  subscriberResponse = () => subscriber();
});

describe('the gate', () => {
  test('every route 404s without RevenueCat configured', async () => {
    const token = await sessionFor('u_a');
    const off = env({ REVENUECAT_SECRET_KEY: undefined });

    expect((await get(token, off)).status).toBe(404);
    expect((await refresh(token, {}, off)).status).toBe(404);
    // Not 401, even with the right secret: nothing here to be locked out of.
    expect((await notify(event('INITIAL_PURCHASE'), WEBHOOK_SECRET, off)).status).toBe(404);
  });

  test('needs both secrets, not either', async () => {
    const token = await sessionFor('u_a');
    const halfOn = env({ REVENUECAT_WEBHOOK_SECRET: '  ' });
    expect((await get(token, halfOn)).status).toBe(404);
  });
});

describe('GET /v1/subscription', () => {
  test('a new account is none, with the free quota when AI is on', async () => {
    const token = await sessionFor('u_a');
    const withAi = env({
      AI_GATEWAY_BASE_URL: 'https://gateway.test',
      GEMINI_API_KEY: 'k',
      GEMINI_MODEL: 'm',
    });
    const state = await stateOf(token, withAi);
    expect(state.status).toBe('none');
    expect(state.expiresAt).toBeNull();
    expect(state.aiQuota).toMatchObject({ limit: 5, used: 0, remaining: 5 });
  });

  test('aiQuota is null when the instance has no AI at all', async () => {
    const token = await sessionFor('u_a');
    expect((await stateOf(token)).aiQuota).toBeNull();
  });

  test('requires a session', async () => {
    expect((await app().request('/v1/subscription', {}, env())).status).toBe(401);
  });

  test('reads the subscription off the session query, with no second round trip', async () => {
    // spec §3.7: `users LEFT JOIN subscriptions` on the read requireSession
    // already makes. With AI off there is no quota row to read, so the whole
    // request is exactly one statement.
    const token = await sessionFor('u_a');
    expect((await notify(event('INITIAL_PURCHASE'))).status).toBe(200);

    const statements: string[] = [];
    const prepare = store.db.prepare.bind(store.db);
    store.db.prepare = ((query: string) => {
      statements.push(query);
      return prepare(query);
    }) as D1Database['prepare'];

    const state = await stateOf(token);
    expect(state.status).toBe('active');
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('LEFT JOIN subscriptions');
  });
});

describe('the webhook', () => {
  describe('B9: refuses anything without the shared secret', () => {
    test('a missing Authorization header', async () => {
      await sessionFor('u_a');
      expect((await notify(event('INITIAL_PURCHASE'), null)).status).toBe(401);
      expect(await getSubscription(store, 'u_a')).toBeNull();
    });

    test('a wrong one', async () => {
      await sessionFor('u_a');
      expect((await notify(event('INITIAL_PURCHASE'), 'whsec_guess')).status).toBe(401);
      expect((await notify(event('INITIAL_PURCHASE'), WEBHOOK_SECRET.slice(0, -1))).status).toBe(401);
      expect((await notify(event('INITIAL_PURCHASE'), `${WEBHOOK_SECRET}x`)).status).toBe(401);
      expect(await getSubscription(store, 'u_a')).toBeNull();
    });

    test('an empty one', async () => {
      await sessionFor('u_a');
      expect((await notify(event('INITIAL_PURCHASE'), '')).status).toBe(401);
      expect((await notify(event('INITIAL_PURCHASE'), 'Bearer ')).status).toBe(401);
      expect(await getSubscription(store, 'u_a')).toBeNull();
    });

    test('accepts it bare or as a bearer token', async () => {
      await sessionFor('u_a');
      expect((await notify(event('INITIAL_PURCHASE'))).status).toBe(200);
      expect((await notify(event('RENEWAL'), `Bearer ${WEBHOOK_SECRET}`)).status).toBe(200);
    });
  });

  test('INITIAL_PURCHASE turns the entitlement on', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));

    const state = await stateOf(token);
    expect(state.status).toBe('active');
    expect(state.expiresAt).toBe(NOW + 30 * DAY);
    expect(await getSubscription(store, 'u_a')).toMatchObject({
      store: 'APP_STORE',
      environment: 'PRODUCTION',
      originalTxnId: 'txn_1',
      entitlement: 'water_bill',
    });
  });

  test('RENEWAL moves the expiry forward', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    await notify(event('RENEWAL', { expiration_at_ms: NOW + 60 * DAY, event_timestamp_ms: NOW + 1 }));
    expect((await stateOf(token)).expiresAt).toBe(NOW + 60 * DAY);
  });

  test('CANCELLATION keeps what was paid for until it runs out', async () => {
    // Auto-renew off is not a refund.
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    await notify(event('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: NOW + 1 }));
    expect((await stateOf(token)).status).toBe('active');
  });

  test('a refund revokes immediately, whichever way RevenueCat spells it', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    await notify(event('CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: NOW + 1 }));
    expect((await stateOf(token)).status).toBe('revoked');

    await notify(event('RENEWAL', { event_timestamp_ms: NOW + 2 }));
    await notify(event('REFUND', { event_timestamp_ms: NOW + 3 }));
    expect((await stateOf(token)).status).toBe('revoked');
  });

  test('BILLING_ISSUE is grace, and grace still grants', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    await notify(
      event('BILLING_ISSUE', {
        expiration_at_ms: NOW - 1,
        grace_period_expiration_at_ms: NOW + 6 * DAY,
        event_timestamp_ms: NOW + 1,
      })
    );
    const state = await stateOf(token);
    expect(state.status).toBe('grace');
    expect(state.expiresAt).toBe(NOW + 6 * DAY);
  });

  test('EXPIRATION ends it', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    await notify(event('EXPIRATION', { expiration_at_ms: NOW - 1, event_timestamp_ms: NOW + 1 }));
    expect((await stateOf(token)).status).toBe('expired');
  });

  test('PRODUCT_CHANGE stays active', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    await notify(
      event('PRODUCT_CHANGE', { event_timestamp_ms: NOW + 1, new_product_id: 'water_bill_yearly' })
    );
    expect((await stateOf(token)).status).toBe('active');
  });

  test('a late, older event does not overwrite a newer one', async () => {
    // RevenueCat retries, and retries arrive out of order.
    const token = await sessionFor('u_a');
    await notify(event('EXPIRATION', { expiration_at_ms: NOW - 1, event_timestamp_ms: NOW + 10 }));
    await notify(event('RENEWAL', { event_timestamp_ms: NOW }));
    expect((await stateOf(token)).status).toBe('expired');
  });

  test('a missed EXPIRATION still expires', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE', { expiration_at_ms: NOW - 1 }));
    expect((await stateOf(token)).status).toBe('expired');
  });

  test('ignores another entitlement, an unknown event, and a stranger — with a 200', async () => {
    await sessionFor('u_a');
    const other = await notify(event('INITIAL_PURCHASE', { entitlement_ids: ['something_else'] }));
    expect(other.status).toBe(200);
    expect((await notify(event('TEST'))).status).toBe(200);
    const stranger = await notify(event('INITIAL_PURCHASE', { app_user_id: '$RCAnonymousID:abc' }));
    expect(stranger.status).toBe(200);
    expect(await getSubscription(store, 'u_a')).toBeNull();
  });

  test('a malformed body is a 400, not a 500', async () => {
    expect((await notify({ nope: true })).status).toBe(400);
  });

  describe('B6: sandbox never unlocks production', () => {
    test('a SANDBOX purchase is stored but grants nothing', async () => {
      const token = await sessionFor('u_a');
      expect((await notify(event('INITIAL_PURCHASE', { environment: 'SANDBOX' }))).status).toBe(200);

      // Stored, so it can be told apart later …
      expect((await getSubscription(store, 'u_a'))?.environment).toBe('SANDBOX');
      // … and worth nothing here.
      expect((await stateOf(token)).status).toBe('none');
    });

    test('unless the instance explicitly allows sandbox', async () => {
      // Proves the test above is not passing for some other reason.
      const token = await sessionFor('u_a');
      await notify(event('INITIAL_PURCHASE', { environment: 'SANDBOX' }));
      expect((await stateOf(token, env({ REVENUECAT_ALLOW_SANDBOX: 'true' }))).status).toBe('active');
    });
  });

  describe('B8: TRANSFER moves the entitlement', () => {
    test('A subscribes, transfers to B: A loses it and B has it', async () => {
      const a = await sessionFor('u_a');
      const b = await sessionFor('u_b');
      await notify(event('INITIAL_PURCHASE'));
      expect((await stateOf(a)).status).toBe('active');

      const response = await notify({
        api_version: '1.0',
        event: {
          id: crypto.randomUUID(),
          type: 'TRANSFER',
          transferred_from: ['u_a'],
          transferred_to: ['$RCAnonymousID:xyz', 'u_b'],
          event_timestamp_ms: NOW + 1,
          environment: 'PRODUCTION',
          store: 'APP_STORE',
        },
      });
      expect(response.status).toBe(200);

      expect((await stateOf(a)).status).toBe('none');
      expect((await stateOf(b)).status).toBe('active');
      // The UNIQUE transaction id went with it rather than blocking it.
      expect((await getSubscription(store, 'u_b'))?.originalTxnId).toBe('txn_1');
      expect(revenueCatCalls).toEqual([]);
    });

    test('with nothing here to move, asks RevenueCat about the new owner', async () => {
      await sessionFor('u_a');
      const b = await sessionFor('u_b');
      await notify({
        api_version: '1.0',
        event: { type: 'TRANSFER', transferred_from: ['u_a'], transferred_to: ['u_b'] },
      });
      expect(revenueCatCalls).toEqual(['https://api.revenuecat.com/v1/subscribers/u_b']);
      expect((await stateOf(b)).status).toBe('active');
    });

    test('a second purchase event for a transaction another account owns is refused', async () => {
      // Without a TRANSFER, one store subscription cannot feed two accounts.
      await sessionFor('u_a');
      await sessionFor('u_b');
      await notify(event('INITIAL_PURCHASE'));
      const response = await notify(event('INITIAL_PURCHASE', { app_user_id: 'u_b' }));
      expect(response.status).toBe(409);
      expect(await getSubscription(store, 'u_b')).toBeNull();
      expect((await getSubscription(store, 'u_a'))?.status).toBe('active');
    });
  });

  test('deleting the account deletes the subscription row', async () => {
    await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    await deleteUser(store, 'u_a');
    expect(await getSubscription(store, 'u_a')).toBeNull();
  });
});

describe('POST /v1/subscription/refresh', () => {
  test("asks RevenueCat about the session's account and stores the answer", async () => {
    const token = await sessionFor('u_a');
    const response = await refresh(token);
    expect(response.status).toBe(200);
    const body = v.parse(SubscriptionRefreshResponseSchema, await response.json());

    expect(body.status).toBe('active');
    expect(revenueCatCalls).toEqual(['https://api.revenuecat.com/v1/subscribers/u_a']);
    expect(await getSubscription(store, 'u_a')).toMatchObject({
      store: 'APP_STORE',
      environment: 'PRODUCTION',
      originalTxnId: 'txn_rest',
    });
  });

  test('B7: a body naming another app_user_id changes nothing', async () => {
    const token = await sessionFor('u_a');
    await sessionFor('u_paid');
    await refresh(token, { app_user_id: 'u_paid', isSubscriber: true });

    expect(revenueCatCalls).toEqual(['https://api.revenuecat.com/v1/subscribers/u_a']);
    expect(await getSubscription(store, 'u_paid')).toBeNull();
  });

  test('B6: a sandbox receipt restored in production grants nothing', async () => {
    subscriberResponse = () => subscriber({ sandbox: true });
    const token = await sessionFor('u_a');
    const body = (await (await refresh(token)).json()) as { status: string };
    expect(body.status).toBe('none');
  });

  test('no entitlement expires what we held', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));
    subscriberResponse = () => subscriber({ entitlement: 'something_else' });

    const body = (await (await refresh(token)).json()) as { status: string };
    expect(body.status).toBe('expired');
  });

  test('a refund on record is revoked', async () => {
    subscriberResponse = () => subscriber({ refunded: true });
    const token = await sessionFor('u_a');
    expect(((await (await refresh(token)).json()) as { status: string }).status).toBe('revoked');
  });

  test('a billing grace period is grace', async () => {
    subscriberResponse = () => subscriber({ expires: NOW - 1, grace: NOW + 3 * DAY });
    const token = await sessionFor('u_a');
    const body = (await (await refresh(token)).json()) as { status: string; expiresAt: number };
    expect(body).toEqual({ status: 'grace', expiresAt: NOW + 3 * DAY });
  });

  test('RevenueCat being down is a 502, and does not cancel anyone', async () => {
    const token = await sessionFor('u_a');
    await notify(event('INITIAL_PURCHASE'));

    subscriberResponse = () => new Response('upstream', { status: 503 });
    expect((await refresh(token)).status).toBe(502);
    subscriberResponse = () => Response.json({ unexpected: 'shape' });
    expect((await refresh(token)).status).toBe(502);

    expect((await stateOf(token)).status).toBe('active');
  });

  test('takes the transaction from a stale owner whose TRANSFER webhook was lost', async () => {
    // RevenueCat says B owns it. A still holding the row is the other half of a
    // TRANSFER we never heard about.
    await sessionFor('u_a');
    const b = await sessionFor('u_b');
    await notify(event('INITIAL_PURCHASE', { original_transaction_id: 'txn_rest' }));

    await refresh(b);
    expect(await getSubscription(store, 'u_a')).toBeNull();
    expect((await stateOf(b)).status).toBe('active');
  });
});
