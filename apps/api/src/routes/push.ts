// 資訊提醒: device push tokens for best-effort OS wakes. Client-owned feed
// spec §15.3, Phase 7.
//
//   PUT  /v1/push/device             register / refresh this device's token
//   PUT  /v1/push/device/wake        the wake switch
//   POST /v1/push/device/unregister  logout, account switch
//
// Signed-in only — a guest has no OS alerts and keeps the foreground Info Inbox.
// Gated on `PUSH_WAKE_ENABLED=true`; otherwise every route here 404s and the
// cron step is a no-op, same as federation, passkeys and subscriptions.
//
// What these routes accept is a token and a boolean. Every input schema is a
// `strictObject`, so cup names, toppings, keywords, quiet hours or any other
// schedule bounce with a 400 instead of being quietly dropped (§4.1).

import {
  PushDeviceRegisterInputSchema,
  PushDeviceUnregisterInputSchema,
  PushWakeToggleInputSchema,
  type PushDeviceResponse,
  type PushUnregisterResponse,
} from '@repo/core';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppBindings } from '../env';
import { notFound } from '../http';
import { limitPushWrites } from '../middleware/rate-limit';
import { pushConfig } from '../push/expo';
import { requireSession } from '../session';
import { registerPushDevice, setPushWake, unregisterPushDevice } from '../storage/push';
import { storeFor } from '../storage/store';
import { validate } from './validate';

export const pushRoutes = new Hono<AppBindings>();

const requirePush = createMiddleware<AppBindings>(async (c, next) => {
  // 404 rather than 401: an instance that sends no wakes has no registration
  // to be locked out of.
  if (!pushConfig(c.env)) throw notFound('Push wakes are not configured on this instance.');
  await next();
});

pushRoutes.use('*', requirePush, requireSession, limitPushWrites);

/**
 * `PUT /v1/push/device`
 *
 * Idempotent for the same account: the generation comes back unchanged. A
 * token that was registered to another account moves here with a fresh
 * generation — so a wake still in flight for the old owner is dropped on the
 * device. Clears any DeviceNotRegistered disable, since the device just proved
 * the token is live.
 */
pushRoutes.put('/device', validate('json', PushDeviceRegisterInputSchema), async (c) => {
  const { token, wakeEnabled } = c.req.valid('json');
  const registration = await registerPushDevice(storeFor(c.env), {
    token,
    userId: c.var.userId,
    wakeEnabled,
    generation: crypto.randomUUID(),
    now: Date.now(),
  });
  const body: PushDeviceResponse = registration;
  return c.json(body);
});

/**
 * `PUT /v1/push/device/wake`
 *
 * 404 when this account holds no such token — it was never registered, moved
 * to another account, or was unregistered. The device should register again.
 */
pushRoutes.put('/device/wake', validate('json', PushWakeToggleInputSchema), async (c) => {
  const { token, enabled } = c.req.valid('json');
  const registration = await setPushWake(storeFor(c.env), {
    token,
    userId: c.var.userId,
    enabled,
    now: Date.now(),
  });
  if (!registration) throw notFound('This device is not registered to this account.');
  const body: PushDeviceResponse = registration;
  return c.json(body);
});

/**
 * `POST /v1/push/device/unregister`
 *
 * Called before the device switches its local profile away from this account.
 * Idempotent: an already-gone registration is `removed: false`, not an error.
 * Only this account's row — a token that has since moved belongs to someone
 * else now.
 */
pushRoutes.post('/device/unregister', validate('json', PushDeviceUnregisterInputSchema), async (c) => {
  const { token } = c.req.valid('json');
  const removed = await unregisterPushDevice(storeFor(c.env), c.var.userId, token);
  const body: PushUnregisterResponse = { removed };
  return c.json(body);
});
