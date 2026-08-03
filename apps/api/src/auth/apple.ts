// Sign in with Apple.
//
// The native flow hands the app an `identityToken` — a JWT Apple signed. All the
// server has to do is verify it properly, which means all four of:
//
//   * signature against Apple's published JWKS (fetched and cached by jose)
//   * `iss === https://appleid.apple.com`
//   * `aud` is one of *our* client ids, not merely a well-formed one
//   * not expired
//
// Skipping the `aud` check is the classic hole: a token Apple issued for a
// completely different app is still validly signed by Apple.
//
// We keep only `sub`, which is opaque and different for every app. No email is
// requested or stored, so a Hide My Email user and everyone else are identical
// to xrend.

import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { AppleConfig } from './config';

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_JWKS_URL = new URL('https://appleid.apple.com/auth/keys');

// Module-level so the key set is cached across requests in a warm isolate
// instead of refetching Apple's JWKS on every sign-in.
const jwks = createRemoteJWKSet(APPLE_JWKS_URL);

export interface AppleIdentity {
  /** Stable, opaque, per-app. This is the whole account link. */
  subject: string;
}

/** Returns the verified identity, or `null` if the token does not check out. */
export async function verifyAppleIdentityToken(
  identityToken: string,
  config: AppleConfig
): Promise<AppleIdentity | null> {
  try {
    const { payload } = await jwtVerify(identityToken, jwks, {
      issuer: APPLE_ISSUER,
      audience: config.audiences,
    });

    const subject = payload.sub;
    if (typeof subject !== 'string' || !subject) return null;

    return { subject };
  } catch {
    // Bad signature, wrong audience, expired, unreachable JWKS — all the same
    // answer, and none of them should tell the caller which.
    return null;
  }
}
