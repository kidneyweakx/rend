// 連結帳號 — publishing to an account you already have somewhere else.
//
// The flow is ordinary OAuth, with the parts that usually get skipped:
//
//   start     registers xrend on that server if it has never seen us, mints a
//             one-time `state`, and hands back an authorize URL. The app opens
//             it in a real browser session — not a webview xrend controls,
//             which would mean xrend could read the password being typed.
//   complete  burns the state, trades the code for a token, and asks that
//             server who the token belongs to before storing anything. The
//             handle shown in Settings is the one its issuer confirmed, not
//             one the client claimed.
//
// Gated on `MASTODON_LINK_REDIRECT_URI`; absent ⇒ every route here 404s. Same
// logic as federation, passkeys and the operator routes: an OAuth client
// registered against a redirect URI that cannot reach this app is not a
// degraded feature, it is a dead end that leaves a registration for a broken
// app on somebody else's server.
//
// Mastodon only. Misskey's API differs and matters.town is a publishing gateway
// with no write API at all, so it can be read from and not posted to. The probe
// says which, rather than offering a button that fails at the last step.

import type { LinkedAccountsResponse, StartLinkResponse } from '@repo/core';
import {
  CompleteLinkInputSchema,
  LinkedAccountSchema,
  LinkedAccountsResponseSchema,
  StartLinkInputSchema,
  StartLinkResponseSchema,
  isHost,
  normalizeHost,
} from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings, Env } from '../env';
import { storeFor, type Store } from '../storage/store';
import { ApiError, badRequest, notFound } from '../http';
import {
  authorizeUrl,
  exchangeCode,
  registerApp,
  verifyCredentials,
  type LinkFailure,
  type RegisteredApp,
} from '../links/mastodon';
import { limitSourceProbes } from '../middleware/rate-limit';
import { requireSession } from '../session';
import {
  consumeState,
  createState,
  deleteLink,
  getApp,
  listLinks,
  putApp,
  putLink,
  toWireLink,
} from '../storage/links';
import { validate } from './validate';

export const linkRoutes = new Hono<AppBindings>();

/** Absent ⇒ the whole feature is off, and every route below 404s. */
function redirectUri(env: Env): string | null {
  return env.MASTODON_LINK_REDIRECT_URI?.trim() || null;
}

const off = () => notFound('Account linking is not configured on this instance.');

/** Failure → the status and code the app can render. Never a bare 500. */
function failure(reason: LinkFailure): ApiError {
  switch (reason) {
    case 'unreachable':
      return new ApiError(502, 'link_unreachable', '連不上那個站。');
    case 'not_mastodon':
      return new ApiError(400, 'link_unsupported', '那個站不支援這種連結方式。');
    case 'expired':
      return new ApiError(400, 'link_expired', '授權過期了，再來一次。');
    case 'rejected':
      return new ApiError(400, 'link_rejected', '那個站拒絕了這次授權。');
  }
}

/**
 * xrend's OAuth client on a host, registering it the first time we meet one.
 *
 * Cached per host and reused for every account there: a client id identifies
 * the application, not the person, so minting one per user would fill each
 * instance's admin panel with copies of us.
 */
async function appFor(
  store: Store,
  host: string,
  uri: string
): Promise<RegisteredApp | LinkFailure> {
  const existing = await getApp(store, host);
  // Re-registered if the redirect URI has moved, because the old client is
  // bound to the old one and would reject every callback.
  if (existing && existing.redirectUri === uri) return existing;

  const registered = await registerApp(host, uri);
  if (!registered.ok) return registered.reason;

  await putApp(store, host, registered.value);
  return registered.value;
}

linkRoutes.use('*', requireSession);

linkRoutes.get('/', async (c) => {
  if (!redirectUri(c.env)) throw off();

  const links = await listLinks(storeFor(c.env), c.var.userId);
  const body: LinkedAccountsResponse = {
    accounts: links.map(toWireLink).sort((a, b) => b.linkedAt - a.linkedAt),
    generatedAt: Date.now(),
  };
  return c.json(v.parse(LinkedAccountsResponseSchema, body));
});

linkRoutes.post(
  '/start',
  limitSourceProbes,
  validate('json', StartLinkInputSchema),
  async (c) => {
    const uri = redirectUri(c.env);
    if (!uri) throw off();

    const host = normalizeHost(c.req.valid('json').host);
    if (!isHost(host)) throw badRequest('Not a usable host.');

    const store = storeFor(c.env);
    const app = await appFor(store, host, uri);
    if (typeof app === 'string') throw failure(app);

    const state = await createState(store, c.var.userId, host, Date.now());
    const body: StartLinkResponse = { authorizeUrl: authorizeUrl(host, app, state), state, host };
    return c.json(v.parse(StartLinkResponseSchema, body));
  }
);

linkRoutes.post(
  '/complete',
  limitSourceProbes,
  validate('json', CompleteLinkInputSchema),
  async (c) => {
    const uri = redirectUri(c.env);
    if (!uri) throw off();

    const { code, state } = c.req.valid('json');
    const store = storeFor(c.env);

    // Burned whatever happens, and it carries the host and the account — so the
    // callback is bound to the request that started it, and a caller cannot
    // name a different host or finish somebody else's authorization.
    const pending = await consumeState(store, state, Date.now());
    if (!pending) throw failure('expired');
    if (pending.userId !== c.var.userId) throw failure('rejected');

    const app = await getApp(store, pending.host);
    if (!app) throw failure('expired');

    const token = await exchangeCode(pending.host, app, code);
    if (!token.ok) throw failure(token.reason);

    // Before storing: the handle has to come from the server that issued the
    // token, or Settings would display a name nobody verified.
    const identity = await verifyCredentials(pending.host, token.value);
    if (!identity.ok) throw failure(identity.reason);

    const link = {
      host: pending.host,
      handle: identity.value.handle,
      name: identity.value.name,
      accessToken: token.value,
      linkedAt: Date.now(),
    };
    await putLink(store, c.var.userId, link);

    return c.json({ account: v.parse(LinkedAccountSchema, toWireLink(link)) }, 201);
  }
);

linkRoutes.delete('/:host', async (c) => {
  if (!redirectUri(c.env)) throw off();

  const host = normalizeHost(c.req.param('host'));
  if (!isHost(host)) throw badRequest('Not a usable host.');

  // Deleted, not deactivated. A stored token nobody can see and nobody can
  // revoke is worse than not having the feature.
  await deleteLink(storeFor(c.env), c.var.userId, host);
  return c.body(null, 204);
});
