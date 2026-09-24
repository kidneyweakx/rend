// 訂閱（幫忙付水費）. spec.md §3.4–3.5.
//
//   GET  /v1/subscription                status + this month's AI quota
//   POST /v1/subscription/refresh        還原購買: ask RevenueCat directly
//   POST /v1/subscription/notifications  RevenueCat's webhook
//
// Gated on `REVENUECAT_SECRET_KEY` + `REVENUECAT_WEBHOOK_SECRET`; either absent
// ⇒ every route here 404s, same as federation, passkeys and the operator
// routes. The free AI quota does not depend on this — `POST /v1/soften`
// reports it too — so an instance with Gemini and no RevenueCat still has the
// five free softens, and simply nothing to buy.
//
// What is never read from a request: who the subscriber is. The two session
// routes use the session's userId and nothing else; the webhook's
// app_user_id is trusted only because the shared secret proved RevenueCat sent
// it (invariant B7).

import type { SubscriptionRefreshResponse, SubscriptionState } from '@repo/core';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import * as v from 'valibot';
import { aiQuotaFor } from '../ai/quota';
import { aiConfigured } from '../ai/softener';
import {
  fetchSubscriber,
  interpretEvent,
  revenueCatConfig,
  subscriptionFor,
  WebhookBodySchema,
  type Fetcher,
  type RevenueCatConfig,
} from '../billing/revenuecat';
import type { AppBindings } from '../env';
import { ApiError, badRequest, notFound, unauthorized } from '../http';
import { limitSubscriptionRefresh } from '../middleware/rate-limit';
import { constantTimeEqual } from '../secrets';
import { requireSession } from '../session';
import { storeFor, type Store } from '../storage/store';
import {
  accountExists,
  expireSubscription,
  getSubscription,
  putSubscription,
  reconcileSubscription,
  transferSubscription,
} from '../storage/subscription';

/** Ask RevenueCat what `userId` has, and store the answer. `false` ⇒ could not ask. */
async function reconcile(
  store: Store,
  config: RevenueCatConfig,
  userId: string,
  fetcher: Fetcher,
  now: number
): Promise<boolean> {
  const lookup = await fetchSubscriber(config, userId, fetcher, now);
  if (!lookup.ok) return false;
  if (lookup.row) await reconcileSubscription(store, lookup.row);
  else await expireSubscription(store, userId, now);
  return true;
}

/**
 * The routes, with the one outbound dependency injectable so tests never reach
 * api.revenuecat.com.
 */
export function subscriptionRoutesWith(deps: { fetch: Fetcher }) {
  const routes = new Hono<AppBindings>();

  const requireRevenueCat = createMiddleware<AppBindings>(async (c, next) => {
    // 404 rather than 401: an instance that sells nothing should not advertise
    // a storefront that is merely locked.
    if (!revenueCatConfig(c.env)) {
      throw notFound('Subscriptions are not configured on this instance.');
    }
    await next();
  });

  routes.use('*', requireRevenueCat);

  /**
   * `GET /v1/subscription`
   *
   * The status comes from `c.var.subscription` — the row `requireSession`
   * already joined onto its account read — so the only query this route adds
   * is the quota row, and only when the instance has AI at all.
   */
  routes.get('/', requireSession, async (c) => {
    const now = new Date();
    const subscription = subscriptionFor(c.env, c.var.subscription, now.getTime());
    const body: SubscriptionState = {
      status: subscription.status,
      expiresAt: subscription.expiresAt,
      aiQuota: aiConfigured(c.env)
        ? await aiQuotaFor(storeFor(c.env), c.var.userId, {
            entitled: subscription.entitled,
            at: now,
          }).snapshot()
        : null,
    };
    return c.json(body);
  });

  /**
   * `POST /v1/subscription/refresh` — 還原購買, and the recovery path when a
   * webhook never arrived.
   *
   * Takes no input on purpose. The account asked about is the session's, and a
   * body naming some other app_user_id has nowhere to go.
   */
  routes.post('/refresh', requireSession, limitSubscriptionRefresh, async (c) => {
    const config = revenueCatConfig(c.env)!;
    const store = storeFor(c.env);
    const now = Date.now();

    if (!(await reconcile(store, config, c.var.userId, deps.fetch, now))) {
      // Could not ask is not "you have nothing" — say so rather than expiring
      // anyone over a RevenueCat outage.
      throw new ApiError(502, 'subscription_unreachable', '現在問不到訂閱狀態，等一下再試。');
    }

    const stored = await getSubscription(store, c.var.userId);
    const subscription = subscriptionFor(
      c.env,
      stored
        ? { status: stored.status, expiresAt: stored.expiresAt, environment: stored.environment }
        : null,
      now
    );
    const body: SubscriptionRefreshResponse = {
      status: subscription.status,
      expiresAt: subscription.expiresAt,
    };
    return c.json(body);
  });

  /**
   * `POST /v1/subscription/notifications` — RevenueCat's webhook.
   *
   * Authenticated by the shared secret RevenueCat sends as the `Authorization`
   * header, compared in constant time. No session: this is server to server.
   *
   * Anything we choose not to act on — an event type that does not change
   * entitlement, another entitlement, an app_user_id that is not an xrend
   * account — is a 200. RevenueCat retries non-2xx, and retrying an event we
   * will never act on only fills its dashboard with failures.
   */
  routes.post('/notifications', async (c) => {
    const config = revenueCatConfig(c.env)!;
    const header = c.req.header('authorization')?.trim() ?? '';
    // RevenueCat sends the configured value verbatim. Accept it bare or as a
    // bearer token, whichever way the dashboard was filled in.
    const presented = /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, '') : header;
    if (!presented || !constantTimeEqual(presented, config.webhookSecret)) {
      throw unauthorized('Not RevenueCat.');
    }

    const parsed = v.safeParse(WebhookBodySchema, await c.req.json().catch(() => null));
    if (!parsed.success) throw badRequest('Not a RevenueCat event.');

    const store = storeFor(c.env);
    const now = Date.now();
    const action = interpretEvent(config, parsed.output.event, now);

    switch (action.kind) {
      case 'ignore':
        return c.json({ ok: true, ignored: action.reason });

      case 'transfer': {
        // The first transferred-to id that is one of our accounts. The rest are
        // RevenueCat aliases or anonymous ids, which own nothing here.
        let to: string | null = null;
        for (const id of action.to) {
          if (await accountExists(store, id)) {
            to = id;
            break;
          }
        }
        const moved = await transferSubscription(store, action.from, to, action.at);
        // Nothing here to move — the old account's row never arrived. The new
        // owner's entitlement is RevenueCat's to state, so ask.
        if (!moved && to) await reconcile(store, config, to, deps.fetch, now);
        return c.json({ ok: true });
      }

      case 'put': {
        if (!(await accountExists(store, action.row.userId))) {
          return c.json({ ok: true, ignored: 'unknown_account' });
        }
        try {
          await putSubscription(store, action.row);
        } catch (error) {
          // UNIQUE(original_txn_id): this store subscription already feeds a
          // different account. Not guessed at here — 409 so RevenueCat retries,
          // which gives a TRANSFER that is still in flight the chance to land
          // first. `refresh` on the new account resolves it from the REST API.
          if (String(error).includes('UNIQUE')) {
            throw new ApiError(
              409,
              'subscription_owned_elsewhere',
              'That transaction belongs to another account.'
            );
          }
          throw error;
        }
        return c.json({ ok: true });
      }
    }
  });

  return routes;
}

export const subscriptionRoutes = subscriptionRoutesWith({
  fetch: (input, init) => fetch(input, init),
});
