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

export const limitPostWrites = withAuthenticatedLimit('POSTS_RATE_LIMITER');
export const limitReactions = withAuthenticatedLimit('REACTIONS_RATE_LIMITER');
export const limitReports = withAuthenticatedLimit('REPORTS_RATE_LIMITER');
export const limitSearches = withAuthenticatedLimit('SEARCH_RATE_LIMITER');

/**
 * Authentication has no verified account id until a ceremony succeeds, so the
 * connecting IP supplied by Cloudflare is the pre-auth identity available here.
 */
export const limitAuthCeremonies = withRateLimit(
  'AUTH_RATE_LIMITER',
  (c) => c.req.header('CF-Connecting-IP') ?? null
);
