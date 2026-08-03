// Anonymous sessions. There is no password, no email and no recovery: the token
// the device stores in MMKV *is* the account. Losing the device loses the
// handle, which for a feed of capybaras and fried chicken is the right trade.
//
// Token format: `<userId>.<base64url(HMAC-SHA256(userId))>`. Verification goes
// through `crypto.subtle.verify`, which compares in constant time.

import { createMiddleware } from 'hono/factory';
import type { AppBindings } from './env';
import { unauthorized } from './http';
import { getUser } from './storage/users';

const encoder = new TextEncoder();

function base64UrlEncode(bytes: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value: string): Uint8Array | null {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function keyFor(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function issueToken(secret: string, userId: string): Promise<string> {
  const signature = await crypto.subtle.sign(
    'HMAC',
    await keyFor(secret),
    encoder.encode(userId)
  );
  return `${userId}.${base64UrlEncode(signature)}`;
}

/** Returns the userId the token vouches for, or `null` if it does not verify. */
export async function verifyToken(secret: string, token: string): Promise<string | null> {
  const separator = token.lastIndexOf('.');
  if (separator <= 0) return null;

  const userId = token.slice(0, separator);
  const signature = base64UrlDecode(token.slice(separator + 1));
  if (!signature) return null;

  const valid = await crypto.subtle.verify(
    'HMAC',
    await keyFor(secret),
    signature as unknown as ArrayBuffer,
    encoder.encode(userId)
  );
  return valid ? userId : null;
}

function bearerFrom(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, ...rest] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return null;
  const token = rest.join(' ').trim();
  return token || null;
}

/**
 * Confirms the account still exists, not just that the token verifies.
 *
 * Session tokens are stateless HMACs, so deleting an account cannot invalidate
 * one — without this check, someone who kept their own token could keep posting
 * after asking us to delete them, which is precisely the promise deletion makes.
 *
 * Costs one small R2 read, so it guards mutations only. Reads are harmless: a
 * deleted account has nothing left to read.
 */
export const requireActiveAccount = createMiddleware<AppBindings>(async (c, next) => {
  if (!(await getUser(c.env.REND_BUCKET, c.var.userId))) {
    throw unauthorized('This account no longer exists.');
  }
  await next();
});

/** Populates `c.var.userId`. Every authenticated route uses it. */
export const requireSession = createMiddleware<AppBindings>(async (c, next) => {
  const token = bearerFrom(c.req.header('authorization'));
  if (!token) throw unauthorized();

  const secret = c.env.SESSION_SECRET;
  if (!secret) {
    throw new Error('SESSION_SECRET is not configured — run `wrangler secret put SESSION_SECRET`.');
  }

  const userId = await verifyToken(secret, token);
  if (!userId) throw unauthorized('This session token did not verify.');

  c.set('userId', userId);
  await next();
});
