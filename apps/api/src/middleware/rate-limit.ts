import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppBindings, Env } from '../env';
import { rateLimited } from '../http';

const MESSAGE = '不用急，稍等一下再試就好。';

type RateLimitBinding = keyof Pick<
  Env,
  | 'POSTS_RATE_LIMITER'
  | 'REACTIONS_RATE_LIMITER'
  | 'REPORTS_RATE_LIMITER'
  | 'SEARCH_RATE_LIMITER'
  | 'AUTH_RATE_LIMITER'
  | 'FEED_RATE_LIMITER'
  | 'SOURCES_RATE_LIMITER'
  | 'AI_SOFTEN_RATE_LIMITER'
  | 'SUBSCRIPTION_RATE_LIMITER'
  | 'PUSH_RATE_LIMITER'
>;
type KeyFor = (c: Context<AppBindings>) => string | null;

function withRateLimit(bindingName: RateLimitBinding, keyFor: KeyFor) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const limiter = c.env[bindingName];

    // Tests and direct local requests do not always have platform bindings. Rate
    // limiting is deployment hardening, so its absence must not break those paths.
    if (!limiter) {
      await next();
      return;
    }

    const key = keyFor(c);
    // Cloudflare always supplies the connecting IP at the edge. Direct local
    // requests do not, and sharing an invented "unknown" bucket would make
    // unrelated local callers throttle one another.
    if (key === null) {
      await next();
      return;
    }

    const { success } = await limiter.limit({ key });
    if (!success) throw rateLimited(MESSAGE);

    await next();
  });
}

function withAuthenticatedLimit(bindingName: RateLimitBinding) {
  // Mobile IPs change and are often shared, while this id is stable and already
  // verified by `requireSession` before authenticated route middleware runs.
  return withRateLimit(bindingName, (c) => c.var.userId);
}

/**
 * For routes `optionalSession` lets guests reach: the account when there is
 * one, the connecting IP when there is not.
 *
 * `withAuthenticatedLimit` cannot be used on these. It reads `c.var.userId`,
 * which a guest request never sets — and because the variable is declared
 * non-optional for the benefit of the authenticated routes, that reads as
 * `undefined` at runtime with nothing in the type system to catch it. The
 * `key === null` guard would not fire either, so every guest would end up
 * sharing one malformed bucket.
 *
 * The two kinds of identity are namespaced apart. A user id and an IP are not
 * going to collide today, but a shared keyspace where they could is not worth
 * the two characters it saves.
 */
function withViewerLimit(bindingName: RateLimitBinding) {
  return withRateLimit(bindingName, (c) => {
    const viewer = c.var.viewerId;
    if (viewer) return `u:${viewer}`;
    const ip = c.req.header('CF-Connecting-IP');
    return ip ? `ip:${ip}` : null;
  });
}

export const limitPostWrites = withAuthenticatedLimit('POSTS_RATE_LIMITER');
export const limitReactions = withAuthenticatedLimit('REACTIONS_RATE_LIMITER');
export const limitReports = withAuthenticatedLimit('REPORTS_RATE_LIMITER');
export const limitSearches = withViewerLimit('SEARCH_RATE_LIMITER');

/**
 * Feed and topics. These had no limiter while they were behind
 * `requireSession`, where the cost of getting an account at all was the
 * ceiling. Guest reads removed that, so they need a real one.
 */
export const limitFeedReads = withViewerLimit('FEED_RATE_LIMITER');

/**
 * Probing and subscribing to a 聯邦來源.
 *
 * The tightest limit here, and the only one that is not really about protecting
 * xrend: these two routes are the only place a caller decides which third-party
 * host xrend sends a request to. A loose budget would make this instance a
 * convenient way to point traffic at somebody else's server.
 */
export const limitSourceProbes = withAuthenticatedLimit('SOURCES_RATE_LIMITER');

/**
 * 還原購買. Every call is a request to RevenueCat's REST API on xrend's key, and
 * that key's rate limit is shared by every account on the instance.
 */
export const limitSubscriptionRefresh = withAuthenticatedLimit('SUBSCRIPTION_RATE_LIMITER');

/**
 * 資訊提醒 device registration. Cheap writes, but each registered token is a
 * device the wake cron will send to, so registering in a loop is not free.
 */
export const limitPushWrites = withAuthenticatedLimit('PUSH_RATE_LIMITER');

/**
 * 「用 AI 再軟一次」, for a request that is actually going to try the model.
 *
 * Not a middleware, because whether a soften request is an AI one is in the
 * body: the same route also serves plain rules results, which cost nothing and
 * must not share this budget. A subscriber has no monthly count, so this is the
 * only ceiling on how many model calls one account can make.
 */
export async function limitAiSoften(c: Context<AppBindings>): Promise<void> {
  const limiter = c.env.AI_SOFTEN_RATE_LIMITER;
  if (!limiter) return;
  const { success } = await limiter.limit({ key: c.var.userId });
  if (!success) throw rateLimited(MESSAGE);
}

/**
 * Authentication has no verified account id until a ceremony succeeds, so the
 * connecting IP supplied by Cloudflare is the pre-auth identity available here.
 */
export const limitAuthCeremonies = withRateLimit(
  'AUTH_RATE_LIMITER',
  (c) => c.req.header('CF-Connecting-IP') ?? null
);
