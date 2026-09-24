import { SoftenInputSchema } from '@repo/core';
import type { SoftenResponse } from '@repo/core';
import { Hono } from 'hono';
import { aiQuotaFor } from '../ai/quota';
import { signSoftenToken } from '../ai/soften-token';
import { aiConfigured, rulesSoftener, softenerFor } from '../ai/softener';
import { subscriptionFor } from '../billing/revenuecat';
import type { AppBindings } from '../env';
import { limitAiSoften } from '../middleware/rate-limit';
import { requireSession } from '../session';
import { storeFor } from '../storage/store';
import { validate } from './validate';

export const softenRoutes = new Hono<AppBindings>();

softenRoutes.use('*', requireSession);

/**
 * `POST /v1/soften`
 *
 * Without `useAi`: the rules result — the same thing the compose screen already
 * computes locally, and the same thing publishing will store.
 *
 * With `useAi` — 「用 AI 再軟一次」 — the Gemini rewrite, when the instance has
 * one, the draft is worth cooling, and the caller has quota or a subscription.
 * An adopted rewrite comes back with a `token`; sending that with the post
 * stores exactly this text without a second model call (spec §3.3). Anything
 * short of adoption is the rules result, labelled `rules`, and uncharged.
 *
 * `quota` is present exactly when the instance has AI softening, so its absence
 * is how the app knows not to draw the button.
 */
softenRoutes.post('/', validate('json', SoftenInputSchema), async (c) => {
  const { text, useAi } = c.req.valid('json');

  if (!aiConfigured(c.env)) {
    // No Gemini: `useAi` is inert and the quota is neither read nor written.
    const body: SoftenResponse = await rulesSoftener.soften(text);
    return c.json(body);
  }

  const now = new Date();
  // From the session's own record — never from anything in the request body.
  const { entitled } = subscriptionFor(c.env, c.var.subscription, now.getTime());
  const quota = aiQuotaFor(storeFor(c.env), c.var.userId, { entitled, at: now });

  if (useAi) await limitAiSoften(c);
  const softener = useAi ? softenerFor(c.env, quota) : rulesSoftener;
  const result = await softener.soften(text);

  const body: SoftenResponse = { ...result, quota: await quota.snapshot() };
  if (result.engine === 'gemini-flash') {
    body.token = await signSoftenToken(
      c.env.SESSION_SECRET,
      c.var.userId,
      result.original,
      result.text,
      now.getTime()
    );
  }
  return c.json(body);
});
