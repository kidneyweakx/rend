import type { ViolentModeResponse } from '@repo/core';
import { ViolentModeInputSchema, ViolentModeResponseSchema } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import { deleteAccount } from '../account/delete';
import type { AppBindings } from '../env';
import { deleteActorActivity } from '../fediverse/actor';
import { fediverseConfig } from '../fediverse/config';
import { deliverToFollowers } from '../fediverse/deliver';
import { notFound } from '../http';
import { requireSession } from '../session';
import { countRawPosts } from '../storage/posts';
import { setViolentMode } from '../storage/users';
import { validate } from './validate';

export const accountRoutes = new Hono<AppBindings>();

accountRoutes.use('*', requireSession);

/**
 * `PUT /v1/account/violent-mode` — 暴力模式.
 *
 * Turns off the door policy on *reading*: uncooled imports become visible to
 * this account, and to nobody else. The next ingest round stops refusing hot
 * posts and stores them as they were actually written.
 *
 * Three things it deliberately does not touch, because they are the product
 * rather than a filter over it:
 *
 *   - the 422 on a hot draft. 「算了啦」 has no bypass, paid or otherwise.
 *   - 宵夜模式. The rule is that the server decides, and it still does.
 *   - the 防捲 lock. Selling somebody their own time back is not a feature.
 *
 * So this changes what you see, never what you may say and never what anybody
 * else sees. It is also why the app goes red while it is on: the colour is the
 * indicator that what is on screen did not go through the cooler.
 */
accountRoutes.put('/violent-mode', validate('json', ViolentModeInputSchema), async (c) => {
  const { enabled } = c.req.valid('json');
  const bucket = c.env.XREND_BUCKET;

  const updated = await setViolentMode(bucket, c.var.userId, enabled);
  if (!updated) throw notFound('This account no longer exists.');

  const body: ViolentModeResponse = {
    enabled,
    // A real count or an honest null — never an estimate. `null` means the scan
    // hit its bound, which is a different thing from "there are none yet".
    rawPosts: enabled ? await countRawPosts(bucket) : null,
  };
  return c.json(v.parse(ViolentModeResponseSchema, body));
});

/**
 * `DELETE /v1/account`
 *
 * Deletes the account and everything attached to it. Required by App Review
 * guideline 5.1.1(v), but the real point is that an account whose posts survive
 * its deletion was never deleted.
 *
 * Federation goes out *first*, while the signing key still exists — a `Delete`
 * of the actor cannot be signed after its key is gone, and unsigned it would be
 * dropped by every server that received it.
 *
 * Returns `complete: false` when a scan hit its page bound. The account record
 * is deliberately left in place in that case so the caller can call again and
 * finish the job; reporting 204 over a partial delete would be the one outcome
 * worse than failing.
 */
accountRoutes.delete('/', async (c) => {
  const userId = c.var.userId;
  const config = fediverseConfig(c.env);

  if (config) {
    // Awaited, not `waitUntil`: the key is about to be deleted, so this has to
    // be signed and sent before the deletion runs, not after the response.
    await deliverToFollowers(
      c.env.XREND_BUCKET,
      config,
      userId,
      deleteActorActivity(config, userId)
    ).catch((error: unknown) => {
      // A remote inbox being down must not block someone deleting their account.
      console.error(`actor Delete delivery failed for ${userId}: ${String(error)}`);
    });
  }

  const summary = await deleteAccount(c.env.XREND_BUCKET, userId);
  return c.json(summary, summary.complete ? 200 : 202);
});
