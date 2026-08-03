// WebAuthn and Apple configuration.
//
// Both are gated the same way federation is: unset means the route 404s rather
// than half-working. A passkey registered against the wrong rpID is not a
// degraded credential, it is one the authenticator will refuse to offer again.

import type { Env } from '../env';

export interface WebAuthnConfig {
  /** The domain the passkey is scoped to. Must match Associated Domains. */
  rpID: string;
  rpName: string;
  /**
   * Origins a ceremony may come from.
   *
   * iOS native passkeys send `https://<rpID>`; Android sends
   * `android:apk-key-hash:<base64>`, which has to be listed explicitly because
   * it cannot be derived from the domain.
   */
  origins: string[];
}

export function webAuthnConfig(env: Env): WebAuthnConfig | null {
  // Falls back to the federation domain: in practice they are the same host, and
  // making someone set it twice is a way to get them out of sync.
  const rpID = (env.WEBAUTHN_RP_ID ?? env.FEDIVERSE_DOMAIN ?? '')
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  if (!rpID) return null;

  const extra = (env.WEBAUTHN_EXTRA_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    rpID,
    rpName: 'xrend',
    origins: [`https://${rpID}`, ...extra],
  };
}

export interface AppleConfig {
  /** Accepted `aud` values: the app's bundle id, plus any Services ID. */
  audiences: string[];
}

export function appleConfig(env: Env): AppleConfig | null {
  const audiences = (env.APPLE_AUDIENCES ?? '')
    .split(',')
    .map((audience) => audience.trim())
    .filter(Boolean);
  return audiences.length > 0 ? { audiences } : null;
}
