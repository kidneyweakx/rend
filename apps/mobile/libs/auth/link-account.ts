// Running the OAuth ceremony that connects a Mastodon account.
//
// `openAuthSessionAsync` rather than a WebView, deliberately: it hands the page
// to the system browser (ASWebAuthenticationSession on iOS), which means the
// instance's login form runs somewhere xrend cannot read the password being
// typed into it. A WebView would work and would also make xrend a plausible
// place for someone's Mastodon password to leak from.
//
// The server does everything that needs a secret. This file opens a URL and
// hands back the `code` — it never sees a client secret or an access token.

import * as WebBrowser from 'expo-web-browser';
import type { LinkedAccount } from '@repo/core';
import { completeAccountLink, startAccountLink } from '../api/xrend';

export type LinkOutcome =
  | { status: 'linked'; account: LinkedAccount }
  /** The system sheet was dismissed, or the instance's consent screen declined. */
  | { status: 'cancelled' }
  | { status: 'failed'; reason: string };

/**
 * Link an account on `host`, start to finish.
 *
 * The `state` compared here is the one the server minted and stored; it is
 * checked again server-side on completion, so this comparison is the early,
 * friendlier half of the check rather than the security boundary.
 */
export async function linkMastodonAccount(host: string): Promise<LinkOutcome> {
  let start: Awaited<ReturnType<typeof startAccountLink>>;
  try {
    start = await startAccountLink(host);
  } catch (error) {
    return { status: 'failed', reason: describe(error) };
  }

  const result = await WebBrowser.openAuthSessionAsync(start.authorizeUrl, redirectUri(), {
    // The instance may already have a session for this person; reusing it is
    // the point of using the system browser at all.
    preferEphemeralSession: false,
  });

  if (result.type !== 'success') return { status: 'cancelled' };

  const callback = safeUrl(result.url);
  if (!callback) return { status: 'failed', reason: 'bad_callback' };

  // Mastodon reports a declined consent screen as `error=access_denied` on the
  // redirect rather than by not redirecting, so this is a cancel, not a fault.
  if (callback.searchParams.get('error')) return { status: 'cancelled' };

  const code = callback.searchParams.get('code');
  const state = callback.searchParams.get('state');
  if (!code || !state) return { status: 'failed', reason: 'bad_callback' };
  if (state !== start.state) return { status: 'failed', reason: 'state_mismatch' };

  try {
    return { status: 'linked', account: await completeAccountLink(code, state) };
  } catch (error) {
    return { status: 'failed', reason: describe(error) };
  }
}

/**
 * Must match `MASTODON_LINK_REDIRECT_URI` on the API exactly.
 *
 * Hard-coded rather than derived from `expo-linking`, which returns an
 * `exp://…` URL in development. Registering an OAuth client against a dev-only
 * redirect on somebody else's instance leaves them a permanent registration for
 * an app that can never complete.
 */
export function redirectUri(): string {
  return 'xrend://oauth/mastodon';
}

function safeUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function describe(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown';
}
