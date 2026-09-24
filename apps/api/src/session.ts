// Anonymous sessions. There is no password and no email: the token the device
// stores in MMKV is what proves the account. Passkeys and Apple are what make it
// recoverable; this file is only about the bearer token those ceremonies mint.
//
// Token format: `<userId>.<epoch>.<base64url(HMAC-SHA256("<userId>.<epoch>"))>`.
// Verification goes through `crypto.subtle.verify`, which compares in constant
// time.
//
// The epoch is what makes 「登出所有裝置」 possible at all. A plain
// `HMAC(userId)` is valid forever and cannot be withdrawn, so a lost phone used
// to mean the only way to lock it out was deleting the account. Bumping the
// stored epoch invalidates every token ever issued for that account, because the
// number they were signed over no longer matches the one on record.
//
// That check costs one small D1 lookup on *every* authenticated request, reads
// included. The account-still-exists check this replaces was deliberately
// mutation-only, on the grounds that a deleted account has nothing left to read
// — true, and irrelevant here: a revoked token belongs to a live account with a
// feed, a post list and a block list behind it. Revocation that only stops
// writes would be a promise the settings screen could not honestly make.

import { storeFor } from './storage/store';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppBindings } from './env';
import { unauthorized } from './http';
import { getSessionAccount } from './storage/users';

const encoder = new TextEncoder();

/** Shared with `ai/soften-token.ts`, the other HMAC this Worker issues. */
export function base64UrlEncode(bytes: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(value: string): Uint8Array | null {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

export async function keyFor(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export interface TokenClaims {
  userId: string;
  /** Must equal the account's stored `tokenEpoch` or the token is spent. */
  tokenEpoch: number;
}

export async function issueToken(
  secret: string,
  userId: string,
  tokenEpoch: number
): Promise<string> {
  const payload = `${userId}.${tokenEpoch}`;
  const signature = await crypto.subtle.sign('HMAC', await keyFor(secret), encoder.encode(payload));
  return `${payload}.${base64UrlEncode(signature)}`;
}

/**
 * What the token claims, or `null` if it does not verify.
 *
 * Verifying only proves the claims were not tampered with — whether the epoch is
 * still current is a question for the account record, which is `requireSession`'s
 * job.
 */
export async function verifyToken(secret: string, token: string): Promise<TokenClaims | null> {
  const signatureAt = token.lastIndexOf('.');
  if (signatureAt <= 0) return null;

  const payload = token.slice(0, signatureAt);
  const signature = base64UrlDecode(token.slice(signatureAt + 1));
  if (!signature) return null;

  const epochAt = payload.lastIndexOf('.');
  if (epochAt <= 0) return null;

  const userId = payload.slice(0, epochAt);
  const raw = payload.slice(epochAt + 1);
  // `Number.parseInt` would accept `0abc`, which would then verify against a
  // signature covering a different string — reject anything that is not exactly
  // the digits we would have written.
  if (!/^\d+$/.test(raw)) return null;
  const tokenEpoch = Number(raw);
  if (!Number.isSafeInteger(tokenEpoch)) return null;

  const valid = await crypto.subtle.verify(
    'HMAC',
    await keyFor(secret),
    signature as unknown as ArrayBuffer,
    encoder.encode(payload)
  );
  return valid ? { userId, tokenEpoch } : null;
}

function bearerFrom(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, ...rest] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return null;
  const token = rest.join(' ').trim();
  return token || null;
}

/**
 * Populates `c.var.userId`. Every authenticated route uses it.
 *
 * Three things have to hold, not one: the signature verifies, the account still
 * exists, and the token's epoch is the account's current one. The last two need
 * the account record, which is why this reads it — see the note at the top of
 * the file for why that cost is on reads too.
 */
async function authenticate(c: Context<AppBindings>, token: string): Promise<string> {
  // Also sets `violentMode` and `subscription` from the record it already has
  // to read — see the notes on those variables in env.ts.
  const secret = c.env.SESSION_SECRET;
  if (!secret) {
    throw new Error('SESSION_SECRET is not configured — run `wrangler secret put SESSION_SECRET`.');
  }

  const claims = await verifyToken(secret, token);
  if (!claims) throw unauthorized('This session token did not verify.');

  const user = await getSessionAccount(storeFor(c.env), claims.userId);
  // Deleting an account cannot invalidate a stateless HMAC, so without this
  // someone who kept their token could keep posting after asking to be deleted.
  if (!user) throw unauthorized('This account no longer exists.');
  // Signed out everywhere since this token was minted.
  if (user.tokenEpoch !== claims.tokenEpoch) {
    throw unauthorized('This session was signed out.');
  }

  c.set('violentMode', user.violentMode === true);
  c.set('subscription', user.subscription);
  return claims.userId;
}

export const requireSession = createMiddleware<AppBindings>(async (c, next) => {
  const token = bearerFrom(c.req.header('authorization'));
  if (!token) throw unauthorized();

  const userId = await authenticate(c, token);
  c.set('userId', userId);
  c.set('viewerId', userId);
  await next();
});

/**
 * Reading without an account — the guest mode the app's 「先看看」 button enters.
 *
 * The distinction that matters is between *no claim* and a *failed claim*:
 *
 * - No `Authorization` header at all is a guest. `viewerId` is null, which
 *   costs the request its block list and its own reaction state, and nothing
 *   else. The counts on a post are public either way.
 * - A header that is present but does not verify is still a 401, exactly as it
 *   is on the write routes. Quietly demoting a revoked or deleted account's
 *   token to guest would be the worst outcome available: the device keeps
 *   browsing, the app goes on believing it is signed in, and 「登出其他裝置」
 *   silently stops meaning anything on the screens people actually look at.
 */
export const optionalSession = createMiddleware<AppBindings>(async (c, next) => {
  const token = bearerFrom(c.req.header('authorization'));
  if (!token) {
    c.set('viewerId', null);
    // A guest never gets 暴力模式 content. Set explicitly rather than left
    // undefined, so the read paths cannot accidentally treat "no claim" as
    // "unset, therefore allowed".
    c.set('violentMode', false);
    c.set('subscription', null);
    await next();
    return;
  }

  const userId = await authenticate(c, token);
  c.set('userId', userId);
  c.set('viewerId', userId);
  await next();
});
