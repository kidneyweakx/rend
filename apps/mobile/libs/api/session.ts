// The signed-in account.
//
// There is no anonymous auto-create any more: an account exists because a
// passkey or an Apple id vouches for it. `libs/auth/` runs those ceremonies and
// hands the resulting session here to be stored.
//
// `readSessionSync()` is synchronous on purpose — the root layout decides
// whether to show the app or the sign-in screen during its own render, and rule
// 10 forbids awaiting anything before the first frame.

import { SessionSchema, type Session } from '@repo/core';
import { prefs, readJson, writeJson } from '../storage';
import { PREF_KEYS } from '../storage/keys';
import { ApiError, setUnauthorizedHandler } from './client';

export function readSessionSync(): Session | null {
  return readJson(prefs, PREF_KEYS.session, SessionSchema);
}

export function saveSession(session: Session): void {
  writeJson(prefs, PREF_KEYS.session, session);
}

/**
 * Discard the stored session.
 *
 * Also the 401 handler: a token the server has stopped accepting would
 * otherwise sit in MMKV failing every request forever, across restarts, because
 * it is still perfectly schema-valid. Dropping it sends the app back to the
 * sign-in screen, where the passkey signs straight back into the same account.
 */
export function clearSession(): void {
  prefs.remove(PREF_KEYS.session);
}

setUnauthorizedHandler(clearSession);

/** The bearer token for an API call, or an `unauthorized` error if signed out. */
export function requireToken(): string {
  const session = readSessionSync();
  if (!session) throw new ApiError('unauthorized', 'Not signed in.');
  return session.token;
}
