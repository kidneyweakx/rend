// The receipt `POST /v1/soften` hands back with an AI rewrite. spec.md §3.3.
//
// The problem it solves: the compose screen promises that what you preview is
// what gets stored. The live preview is the local rules engine, and the AI
// rewrite is one explicit button press — so publishing must store *that*
// rewrite, not ask the model again (a second call is a second cost, and at any
// temperature a model is not a guarantee of the same words).
//
// So the server signs what it just produced, and publishing adopts it only if
// the signature holds:
//
//   HMAC-SHA256(SESSION_SECRET,
//     "xrend-soften-v1.<userId>.<sha256(original)>.<sha256(softened)>.<exp>")
//
// Wire form: `<exp>.<base64url(softened)>.<base64url(signature)>`. The softened
// text rides inside because `CreatePostInput` carries only the draft and the
// token. Stateless — nothing to store, nothing to sweep.
//
// What binds it: the account (another account's token is worthless), the
// draft (edit one character after pressing the button and it no longer
// applies), the rewrite (it cannot be swapped for other text), and 15 minutes.
//
// The `xrend-soften-v1` prefix is domain separation. Session tokens are signed
// with the same secret over `<userId>.<epoch>`; the prefix guarantees no string
// this file signs can ever be the payload of one.

import { SOFTEN_TOKEN_TTL_MS } from '@repo/core';
import { base64UrlDecode, base64UrlEncode, keyFor } from '../session';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const DOMAIN = 'xrend-soften-v1';

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function payloadFor(
  userId: string,
  original: string,
  softened: string,
  exp: number
): Promise<Uint8Array> {
  const [originalHash, softenedHash] = await Promise.all([sha256Hex(original), sha256Hex(softened)]);
  return encoder.encode(`${DOMAIN}.${userId}.${originalHash}.${softenedHash}.${exp}`);
}

export async function signSoftenToken(
  secret: string,
  userId: string,
  original: string,
  softened: string,
  now: number
): Promise<string> {
  const exp = now + SOFTEN_TOKEN_TTL_MS;
  const signature = await crypto.subtle.sign(
    'HMAC',
    await keyFor(secret),
    (await payloadFor(userId, original, softened, exp)) as unknown as ArrayBuffer
  );
  const text = encoder.encode(softened);
  return `${exp}.${base64UrlEncode(text.buffer as ArrayBuffer)}.${base64UrlEncode(signature)}`;
}

/**
 * The softened text this token vouches for, or `null` if it does not verify
 * for this account and this draft, or has expired.
 *
 * `null` is not an error to the caller: publishing falls back to the rules
 * softener and says so in `softenedBy`.
 */
export async function verifySoftenToken(
  secret: string,
  userId: string,
  original: string,
  token: string,
  now: number
): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [rawExp, rawText, rawSignature] = parts as [string, string, string];

  // Same reasoning as the session token's epoch: only exactly the digits we
  // would have written.
  if (!/^\d+$/.test(rawExp)) return null;
  const exp = Number(rawExp);
  if (!Number.isSafeInteger(exp) || exp <= now) return null;

  const textBytes = base64UrlDecode(rawText);
  const signature = base64UrlDecode(rawSignature);
  if (!textBytes || !signature) return null;

  let softened: string;
  try {
    softened = decoder.decode(textBytes);
  } catch {
    return null;
  }

  // `crypto.subtle.verify` compares in constant time.
  const valid = await crypto.subtle.verify(
    'HMAC',
    await keyFor(secret),
    signature as unknown as ArrayBuffer,
    (await payloadFor(userId, original, softened, exp)) as unknown as ArrayBuffer
  );
  return valid ? softened : null;
}
