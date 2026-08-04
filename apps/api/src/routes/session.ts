import { storeFor } from '../storage/store';
import { handleFor, type SessionToken } from '@repo/core';
import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { notFound } from '../http';
import { fediverseHandleFor } from './fediverse';
import { limitAuthCeremonies } from '../middleware/rate-limit';
import { issueToken, requireSession } from '../session';
import { listCredentials } from '../storage/credentials';
import { bumpTokenEpoch, getUser } from '../storage/users';

export const sessionRoutes = new Hono<AppBindings>();

/**
 * `GET /v1/session` — who the caller is.
 *
 * There is no `POST` here any more: accounts are created by a passkey or Apple
 * ceremony, in `routes/auth.ts`. An endpoint that mints an account for anyone
 * who asks is not something to leave lying next to real credentials.
 */
sessionRoutes.get('/', requireSession, async (c) => {
  const userId = c.var.userId;
  const user = await getUser(storeFor(c.env), userId);
  if (!user) throw notFound('This account no longer exists.');

  const credentials = await listCredentials(c.env.XREND_BUCKET, userId);
  return c.json({
    userId,
    handle: handleFor(userId),
    fediverseHandle: fediverseHandleFor(c.env, userId),
    authMethods: [...new Set(credentials.map((entry) => entry.method))],
    violentMode: user.violentMode === true,
    createdAt: user.createdAt,
  });
});

/**
 * `POST /v1/session/revoke` — 「登出所有裝置」.
 *
 * The thing to reach for when a phone is lost. Bumping the account's token epoch
 * invalidates every token ever issued for it; the caller gets a new one back so
 * the device making the request stays signed in.
 *
 * Credentials are untouched on purpose. This ends sessions, it does not remove
 * the passkey that can start a new one — and removing the last credential is
 * refused elsewhere for the same reason: it would lock the owner out for good.
 *
 * Rate limited on the auth namespace: it is a read-modify-write on the account
 * record, and it is reachable with nothing but a valid token.
 */
sessionRoutes.post('/revoke', limitAuthCeremonies, requireSession, async (c) => {
  const tokenEpoch = await bumpTokenEpoch(storeFor(c.env), c.var.userId);
  // `requireSession` just read this account, so a null here means it was deleted
  // in between — report that rather than minting a token for nobody.
  if (tokenEpoch === null) throw notFound('This account no longer exists.');

  const body: SessionToken = {
    token: await issueToken(c.env.SESSION_SECRET, c.var.userId, tokenEpoch),
  };
  return c.json(body);
});
