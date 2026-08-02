import { handleFor } from '@repo/core';
import type { Session } from '@repo/core';
import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { notFound } from '../http';
import { fediverseHandleFor } from './fediverse';
import { issueToken, requireSession } from '../session';
import { createUser, getUser } from '../storage/users';

export const sessionRoutes = new Hono<AppBindings>();

/**
 * `POST /v1/session` — the entire signup flow. The app calls this once on first
 * launch and keeps the token in MMKV forever.
 */
sessionRoutes.post('/', async (c) => {
  const user = await createUser(c.env.REND_BUCKET, Date.now());
  const token = await issueToken(c.env.SESSION_SECRET, user.id);
  const body: Session = {
    userId: user.id,
    handle: handleFor(user.id),
    token,
    fediverseHandle: fediverseHandleFor(c.env, user.id),
  };
  return c.json(body, 201);
});

/** `GET /v1/session` — who the caller is, for the settings screen. */
sessionRoutes.get('/', requireSession, async (c) => {
  const userId = c.var.userId;
  const user = await getUser(c.env.REND_BUCKET, userId);
  if (!user) throw notFound('This account no longer exists.');
  return c.json({
    userId,
    handle: handleFor(userId),
    fediverseHandle: fediverseHandleFor(c.env, userId),
    createdAt: user.createdAt,
  });
});
