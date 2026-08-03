import { handleFor } from '@repo/core';
import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { notFound } from '../http';
import { fediverseHandleFor } from './fediverse';
import { requireSession } from '../session';
import { listCredentials } from '../storage/credentials';
import { getUser } from '../storage/users';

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
  const user = await getUser(c.env.XREND_BUCKET, userId);
  if (!user) throw notFound('This account no longer exists.');

  const credentials = await listCredentials(c.env.XREND_BUCKET, userId);
  return c.json({
    userId,
    handle: handleFor(userId),
    fediverseHandle: fediverseHandleFor(c.env, userId),
    authMethods: [...new Set(credentials.map((entry) => entry.method))],
    createdAt: user.createdAt,
  });
});
