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
import { accountProfileKey, isGuestProfileKey, localProfileKey } from '../algorithm/profile';
import { planGuestMerge } from '../cups/guest-merge';
import * as v from 'valibot';

const PendingGuestMergeSchema = v.object({
  sourceProfileKey: v.string(),
  targetProfileKey: v.string(),
});

export type PendingGuestMerge = v.InferOutput<typeof PendingGuestMergeSchema>;

export function readPendingGuestMergeSync(): PendingGuestMerge | null {
  return readJson(prefs, PREF_KEYS.guestMergePending, PendingGuestMergeSchema);
}

export function clearPendingGuestMerge(): void {
  prefs.remove(PREF_KEYS.guestMergePending);
}

export function readSessionSync(): Session | null {
  return readJson(prefs, PREF_KEYS.session, SessionSchema);
}

export function saveSession(session: Session): void {
  const sourceProfileKey = localProfileKey(prefs);
  if (isGuestProfileKey(sourceProfileKey)) {
    const targetProfileKey = accountProfileKey(session.userId);
    const plan = planGuestMerge(prefs, sourceProfileKey, targetProfileKey);
    if (plan.kind === 'ready') {
      writeJson(prefs, PREF_KEYS.guestMergePending, {
        sourceProfileKey,
        targetProfileKey,
      });
    } else {
      clearPendingGuestMerge();
    }
  }
  writeJson(prefs, PREF_KEYS.session, session);
  // Signing in ends guest mode. Leaving the flag set would mean a signed-in
  // account still counted as a guest everywhere the two are checked together.
  prefs.remove(PREF_KEYS.guest);
  // 暴力模式 lives on the account, so signing in on a new phone has to bring the
  // red theme with it. Without this the server would be serving uncooled posts
  // into an app that still looks completely normal — which is the one state
  // this mode must never be in.
  prefs.set(PREF_KEYS.violentMode, session.violentMode);
}

export function readGuestSync(): boolean {
  return prefs.getBoolean(PREF_KEYS.guest) === true;
}

/** 「先看看」 on the sign-in screen. Creates nothing and asks the server nothing. */
export function enterGuestMode(): void {
  prefs.set(PREF_KEYS.guest, true);
}

/** Back to the sign-in screen — from 「登入」 in settings, or on sign-out. */
export function leaveGuestMode(): void {
  prefs.remove(PREF_KEYS.guest);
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

/**
 * The bearer token if there is one, or null.
 *
 * For reads only. Sending no header is what the server reads as a guest, so
 * this must return null rather than throw — but the flip side is that any
 * *write* using this would silently attempt itself as a guest and come back
 * 401. Writes use `requireToken()`.
 */
export function optionalToken(): string | null {
  return readSessionSync()?.token ?? null;
}
