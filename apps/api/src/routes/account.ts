import { Hono } from 'hono';
import { deleteAccount } from '../account/delete';
import type { AppBindings } from '../env';
import { deleteActorActivity } from '../fediverse/actor';
import { fediverseConfig } from '../fediverse/config';
import { deliverToFollowers } from '../fediverse/deliver';
import { requireActiveAccount, requireSession } from '../session';

export const accountRoutes = new Hono<AppBindings>();

accountRoutes.use('*', requireSession, requireActiveAccount);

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
