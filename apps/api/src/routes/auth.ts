// Passkeys and Sign in with Apple. There are no passwords and no email.
//
// The account itself does not change: still a `u_<uuid>`, still a derived
// Chinese handle, still the same fediverse actor. What these add is *recovery* —
// before, losing the device lost the account outright.
//
// A user may hold several credentials (a passkey per device, plus Apple), which
// is what makes a new phone survivable. Revoking is allowed until only one is
// left; removing the last one would lock the account away forever.

import { storeFor } from '../storage/store';
import {
  AppleLoginInputSchema,
  AuthCredentialRenameInputSchema,
  PasskeyLoginInputSchema,
  PasskeyRegisterInputSchema,
  handleFor,
  type AuthCredential,
  type AuthCredentialList,
  type AuthMethod,
  type Session,
} from '@repo/core';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { Hono } from 'hono';
import { verifyAppleIdentityToken } from '../auth/apple';
import { appleConfig, webAuthnConfig } from '../auth/config';
import { finishLogin, finishRegistration, startLogin, startRegistration } from '../auth/webauthn';
import type { AppBindings, Env } from '../env';
import { ApiError, badRequest, notFound, unauthorized } from '../http';
import { limitAuthCeremonies } from '../middleware/rate-limit';
import { fediverseHandleFor } from './fediverse';
import { issueToken, requireSession, verifyToken } from '../session';
import {
  deleteAppleLink,
  deletePasskey,
  getAppleLink,
  getPasskey,
  listCredentials,
  putAppleLink,
  putPasskey,
  renameCredential,
  takeChallenge,
  updatePasskeyCounter,
  type CredentialIndexEntry,
} from '../storage/credentials';
import { createUser, getUser } from '../storage/users';
import { validate } from './validate';

export const authRoutes = new Hono<AppBindings>();

// These paths must work before a session exists, which is also why their burst
// protection cannot depend on a session identity. Credential management below
// remains session-authenticated and is not part of the brute-force surface.
authRoutes.use('/passkey/*', limitAuthCeremonies);
authRoutes.use('/apple', limitAuthCeremonies);
authRoutes.use('/dev', limitAuthCeremonies);

/** Credentials cannot verify ⇒ the same answer regardless of which step failed. */
const REJECTED = () => new ApiError(401, 'unauthorized', '這組憑證沒有通過驗證。');

function requireWebAuthn(env: Env) {
  const config = webAuthnConfig(env);
  if (!config) throw notFound('Passkeys are not configured on this instance.');
  return config;
}

/** The caller's user id when they are already signed in, else `null`. */
async function currentUserId(env: Env, authorization: string | undefined): Promise<string | null> {
  if (!authorization) return null;
  const [scheme, ...rest] = authorization.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return null;
  const token = rest.join(' ').trim();
  if (!token) return null;
  // Only the signature is checked here. This decides whether a passkey ceremony
  // *adds* to an account or starts a new one, and the verify step writes the
  // credential against whatever id comes back — so a stale epoch would silently
  // attach a device to an account that was signed out everywhere.
  const claims = await verifyToken(env.SESSION_SECRET, token);
  if (!claims) return null;

  const user = await getUser(storeFor(env), claims.userId);
  return user && user.tokenEpoch === claims.tokenEpoch ? claims.userId : null;
}

async function methodsFor(bucket: R2Bucket, userId: string): Promise<AuthMethod[]> {
  const credentials = await listCredentials(bucket, userId);
  return [...new Set(credentials.map((entry) => entry.method))];
}

async function sessionFor(env: Env, userId: string): Promise<Session> {
  // Every ceremony that reaches here has already written the account, so the
  // record is there to read. Defaulting to 0 rather than throwing would mint a
  // token that `requireSession` then rejects on the very next request.
  const user = await getUser(storeFor(env), userId);
  if (!user) throw new Error(`sessionFor(${userId}) ran before the account was written.`);

  return {
    userId,
    handle: handleFor(userId),
    token: await issueToken(env.SESSION_SECRET, userId, user.tokenEpoch),
    fediverseHandle: fediverseHandleFor(env, userId),
    authMethods: await methodsFor(env.XREND_BUCKET, userId),
    violentMode: user.violentMode === true,
  };
}

/**
 * `POST /v1/auth/passkey/register/options`
 *
 * Signed in ⇒ adds a passkey to the current account. Signed out ⇒ starts a new
 * one. The account is *not* written yet: an abandoned ceremony should not leave
 * an empty account behind, so the user row is created on verify.
 */
authRoutes.post('/passkey/register/options', async (c) => {
  const config = requireWebAuthn(c.env);
  const existingUser = await currentUserId(c.env, c.req.header('authorization'));

  const userId = existingUser ?? `u_${crypto.randomUUID()}`;
  const existing = existingUser ? await listCredentials(c.env.XREND_BUCKET, existingUser) : [];

  const ceremony = await startRegistration(
    c.env.XREND_BUCKET,
    config,
    userId,
    existing,
    Date.now()
  );
  return c.json({ options: ceremony.options });
});

authRoutes.post(
  '/passkey/register/verify',
  validate('json', PasskeyRegisterInputSchema),
  async (c) => {
    const config = requireWebAuthn(c.env);
    const { credential, label } = c.req.valid('json');
    const response = credential as unknown as RegistrationResponseJSON;

    const expected = response.response?.clientDataJSON;
    if (typeof expected !== 'string') throw badRequest('That is not a registration response.');

    const challenge = readChallengeFromClientData(expected);
    if (!challenge) throw badRequest('That response carries no challenge.');

    const stored = await takeChallenge(c.env.XREND_BUCKET, challenge, Date.now());
    if (!stored || stored.purpose !== 'register' || !stored.userId) throw REJECTED();

    const verified = await finishRegistration(config, response, stored.challenge);
    if (!verified) throw REJECTED();

    const now = Date.now();
    // Created only now that a real authenticator has answered — an abandoned
    // ceremony leaves nothing behind.
    if (!(await getUser(storeFor(c.env), stored.userId))) {
      await createUser(storeFor(c.env), now, stored.userId);
    }

    await putPasskey(c.env.XREND_BUCKET, {
      credentialId: verified.credentialId,
      userId: stored.userId,
      publicKey: verified.publicKey,
      counter: verified.counter,
      transports: verified.transports,
      label,
      createdAt: now,
    });

    return c.json(await sessionFor(c.env, stored.userId), 201);
  }
);

authRoutes.post('/passkey/login/options', async (c) => {
  const config = requireWebAuthn(c.env);
  return c.json({ options: await startLogin(c.env.XREND_BUCKET, config, Date.now()) });
});

authRoutes.post('/passkey/login/verify', validate('json', PasskeyLoginInputSchema), async (c) => {
  const config = requireWebAuthn(c.env);
  const response = c.req.valid('json').credential as unknown as AuthenticationResponseJSON;

  const clientDataJSON = response.response?.clientDataJSON;
  if (typeof clientDataJSON !== 'string' || typeof response.id !== 'string') {
    throw badRequest('That is not an authentication response.');
  }

  const challenge = readChallengeFromClientData(clientDataJSON);
  if (!challenge) throw badRequest('That response carries no challenge.');

  const stored = await takeChallenge(c.env.XREND_BUCKET, challenge, Date.now());
  if (!stored || stored.purpose !== 'login') throw REJECTED();

  const passkey = await getPasskey(c.env.XREND_BUCKET, response.id);
  if (!passkey) throw REJECTED();

  const counter = await finishLogin(config, response, stored.challenge, passkey);
  if (counter === null) throw REJECTED();

  await updatePasskeyCounter(c.env.XREND_BUCKET, passkey, counter);
  return c.json(await sessionFor(c.env, passkey.userId));
});

/**
 * `POST /v1/auth/apple`
 *
 * Signed in ⇒ links Apple to the current account. Signed out ⇒ signs in, or
 * creates an account the first time this Apple id is seen.
 */
authRoutes.post('/apple', validate('json', AppleLoginInputSchema), async (c) => {
  const config = appleConfig(c.env);
  if (!config) throw notFound('Sign in with Apple is not configured on this instance.');

  const identity = await verifyAppleIdentityToken(c.req.valid('json').identityToken, config);
  if (!identity) throw REJECTED();

  const bucket = c.env.XREND_BUCKET;
  const store = storeFor(c.env);
  const now = Date.now();
  const linked = await getAppleLink(bucket, identity.subject);
  const signedInAs = await currentUserId(c.env, c.req.header('authorization'));

  // Already attached to a different account — silently moving it would detach
  // somebody's only credential from an account they can still reach.
  if (linked && signedInAs && linked !== signedInAs) {
    throw new ApiError(409, 'already_linked', '這個 Apple 帳號已經連到另一個帳號了。');
  }

  const userId = linked ?? signedInAs ?? `u_${crypto.randomUUID()}`;
  if (!(await getUser(store, userId))) await createUser(store, now, userId);
  if (!linked) await putAppleLink(bucket, identity.subject, userId, now);

  return c.json(await sessionFor(c.env, userId), linked ? 200 : 201);
});

/**
 * `POST /v1/auth/dev` — development only, and 404s unless `DEV_AUTH_SECRET` is
 * set.
 *
 * Exists because a simulator has no usable authenticator: passkeys need
 * Associated Domains pointing at a real HTTPS host, and Sign in with Apple needs
 * a provisioned bundle. Without this there is no way to get past the sign-in
 * screen locally, and no way for the seed script to hold a session.
 *
 * Accounts are **deterministic per slot**, so signing in again after a reinstall
 * lands on the same account with the same posts instead of littering the bucket
 * with throwaways. `as` picks the slot; omit it for the default one.
 *
 * Setting `DEV_AUTH_SECRET` in production hands out accounts to anyone who
 * knows the string. It is a password.
 */
authRoutes.post('/dev', async (c) => {
  const secret = c.env.DEV_AUTH_SECRET;
  if (!secret) throw notFound('No route here.');

  const body = (await c.req.json().catch(() => null)) as
    | { secret?: unknown; as?: unknown }
    | null;
  if (typeof body?.secret !== 'string' || body.secret !== secret) throw unauthorized();

  const slot = typeof body.as === 'string' && body.as.trim() ? body.as.trim() : 'default';
  const userId = await devUserId(slot);

  if (!(await getUser(storeFor(c.env), userId))) {
    await createUser(storeFor(c.env), Date.now(), userId);
  }
  return c.json(await sessionFor(c.env, userId));
});

/** `u_dev_<hash>` — stable for a given slot, and never collides with a real uuid. */
async function devUserId(slot: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(slot));
  const hex = Array.from(new Uint8Array(digest).slice(0, 6), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  return `u_dev${hex}`;
}

function credentialRow(entry: CredentialIndexEntry): AuthCredential {
  return {
    id: entry.id,
    method: entry.method,
    label: entry.label,
    createdAt: entry.createdAt,
    // The session token is not tied to a specific credential, so we cannot
    // honestly claim which one is in use right now.
    current: false,
  };
}

authRoutes.get('/credentials', requireSession, async (c) => {
  const entries = await listCredentials(c.env.XREND_BUCKET, c.var.userId);
  const body: AuthCredentialList = { credentials: entries.map(credentialRow) };
  return c.json(body);
});

/**
 * `PATCH /v1/auth/credentials/:id` — rename one credential.
 *
 * Returns the whole list rather than 204, so the screen that just renamed a row
 * cannot end up showing a name the server did not store — the trimming below is
 * the server's decision, not the client's.
 */
authRoutes.patch(
  '/credentials/:id',
  requireSession,
  validate('json', AuthCredentialRenameInputSchema),
  async (c) => {
    const bucket = c.env.XREND_BUCKET;
    const userId = c.var.userId;
    const id = decodeURIComponent(c.req.param('id'));

    // Listing first is the ownership check: an id belonging to someone else is
    // simply not in here, and answers 404 like any other id we do not hold.
    const entries = await listCredentials(bucket, userId);
    const target = entries.find((entry) => entry.id === id);
    if (!target) throw notFound('沒有這組憑證。');

    // Whitespace-only is not a name. Folding it to `null` keeps "unnamed" a
    // single state instead of two that render differently.
    const trimmed = c.req.valid('json').label?.trim() ?? '';
    const updated = await renameCredential(bucket, userId, target, trimmed || null);

    const body: AuthCredentialList = {
      credentials: entries.map((entry) => credentialRow(entry === target ? updated : entry)),
    };
    return c.json(body);
  }
);

authRoutes.delete('/credentials/:id', requireSession, async (c) => {
  const bucket = c.env.XREND_BUCKET;
  const userId = c.var.userId;
  const id = decodeURIComponent(c.req.param('id'));

  const entries = await listCredentials(bucket, userId);
  const target = entries.find((entry) => entry.id === id);
  if (!target) throw notFound('沒有這組憑證。');

  // Removing the last way in would lock the account away with no recovery path.
  if (entries.length <= 1) {
    throw new ApiError(409, 'last_credential', '這是唯一一組憑證，拿掉就進不來了。');
  }

  if (target.method === 'apple') {
    await deleteAppleLink(bucket, userId, target.id.replace(/^apple:/, ''));
  } else {
    await deletePasskey(bucket, userId, target.id);
  }

  return c.body(null, 204);
});

/**
 * Pull the challenge back out of `clientDataJSON`.
 *
 * The challenge is the storage key, so we need it before we can look up what we
 * issued. This is only a lookup — @simplewebauthn re-parses the same bytes and
 * checks the challenge properly during verification, so a forged value here
 * cannot get past the ceremony, it just fails to find a record.
 */
function readChallengeFromClientData(clientDataJSON: string): string | null {
  try {
    const padded = clientDataJSON.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
    const parsed = JSON.parse(json) as { challenge?: unknown };
    return typeof parsed.challenge === 'string' ? parsed.challenge : null;
  } catch {
    return null;
  }
}
