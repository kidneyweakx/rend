// The anonymous account. Created once on first launch and kept in MMKV forever.
//
// `readSessionSync()` is synchronous on purpose: the feed screen needs a token
// during its own render to decide whether to paint a cached page, and rule 10
// forbids awaiting anything before the first frame.

import { SessionSchema, type Session } from '@repo/core';
import { prefs, readJson, writeJson } from '../storage';
import { PREF_KEYS } from '../storage/keys';
import { apiRequest, setUnauthorizedHandler } from './client';

export function readSessionSync(): Session | null {
  return readJson(prefs, PREF_KEYS.session, SessionSchema);
}

let inFlight: Promise<Session> | null = null;

/**
 * Return the stored session, creating one if this device has never had one.
 *
 * Concurrent callers share a single in-flight request — otherwise a cold start
 * that renders the feed and the settings tab at once would create two accounts.
 */
export async function ensureSession(): Promise<Session> {
  const existing = readSessionSync();
  if (existing) return existing;

  inFlight ??= apiRequest('/v1/session', { method: 'POST', schema: SessionSchema })
    .then((session) => {
      writeJson(prefs, PREF_KEYS.session, session);
      return session;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

/**
 * Discard a token the server rejected. The next `ensureSession()` creates a
 * fresh account — the old one is unreachable either way, and an app that can
 * never authenticate again is worse than one that starts over.
 */
export function clearSession(): void {
  prefs.remove(PREF_KEYS.session);
  inFlight = null;
}

// Registered once, at import time, so any 401 from any endpoint drops the dead
// token instead of leaving it in MMKV to fail every future request.
setUnauthorizedHandler(clearSession);
