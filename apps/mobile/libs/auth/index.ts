// Signing in. Two ways, no passwords, nothing to remember.
//
// Both ceremonies end the same way: the server returns a `Session`, which goes
// into MMKV and flips the root layout from the sign-in screen to the app.
//
// The account stays anonymous either way — the handle is still derived from a
// random id, and Apple's subject is opaque and per-app. What these buy is
// recovery: a passkey syncs through iCloud Keychain, so a new phone signs into
// the same 軟爛的水豚 rather than starting over.

import {
  AccountDeletionSchema,
  PasskeyOptionsResponseSchema,
  SessionSchema,
  SessionTokenSchema,
  type AccountDeletion,
  type Session,
} from "@repo/core";
import * as AppleAuthentication from "expo-apple-authentication";
import { Platform } from "react-native";
import * as passkeys from "react-native-passkeys";
import { apiRequest, ApiError } from "../api/client";
import {
  clearSession,
  readSessionSync,
  requireToken,
  saveSession,
} from "../api/session";
import { accountProfileKey, openAlgorithmDatabase } from "../algorithm";
import { clearLocalAccountState } from "./local-account-state";
import { forgetPushForDeletedProfile } from "../push/native";
import { prefs, viewport } from "../storage";

/**
 * Delete the account and everything attached to it. Irreversible.
 *
 * Current D1-backed servers delete indexed data exhaustively and return
 * `complete: true`. The loop remains for compatibility with older deployed
 * servers that used bounded R2 scans and asked the client to continue.
 */
export async function deleteAccount(): Promise<AccountDeletion> {
  let last: AccountDeletion | null = null;

  for (let attempt = 0; attempt < MAX_DELETE_PASSES; attempt += 1) {
    last = await apiRequest("/v1/account", {
      method: "DELETE",
      token: requireToken(),
      schema: AccountDeletionSchema,
    });
    if (last.complete) {
      const session = readSessionSync();
      try {
        if (session) {
          // The server dropped this device's push row as its first step, so
          // there is nothing left to unregister — only the local generation
          // and alerts to forget before the namespace switches (§15.3).
          await forgetPushForDeletedProfile(accountProfileKey(session.userId));
          const db = await openAlgorithmDatabase();
          await clearLocalAccountState(accountProfileKey(session.userId), {
            db,
            prefs,
            viewport,
          });
        }
      } finally {
        // The server has confirmed the account is gone. Clear the token even
        // if local SQLite cleanup fails, so this device cannot keep rendering
        // the deleted account or retrying with a dead credential.
        clearSession();
      }
      return last;
    }
  }

  // Out of passes with work still outstanding. The account still exists, so the
  // session stays — signing out here would strand data with no way back to it.
  throw new AuthError("unknown");
}

/** Enough for any plausible account; the bound exists so a bug cannot spin here. */
const MAX_DELETE_PASSES = 8;

/**
 * 「登出其他裝置」 — end every session except this one.
 *
 * What to reach for when a phone is lost. The server bumps the account's token
 * epoch, which kills every token ever issued for it, and hands back a fresh one
 * so this device stays signed in.
 *
 * Credentials are untouched: this ends sessions, it does not remove the passkey
 * on the lost phone. Removing that is a separate, deliberate act in the same
 * screen — and the last one cannot be removed at all, because that would lock
 * the owner out for good.
 */
export async function signOutOtherDevices(): Promise<void> {
  const current = readSessionSync();
  if (!current) throw new AuthError("rejected");

  let token: string;
  try {
    ({ token } = await apiRequest("/v1/session/revoke", {
      method: "POST",
      token: requireToken(),
      schema: SessionTokenSchema,
    }));
  } catch (error) {
    throw new AuthError(authFailureFrom(error));
  }

  // The old token is already dead on the server by the time this resolves, so
  // the replacement has to be persisted — dropping it here would sign this
  // device out too, which is the one outcome the caller did not ask for.
  saveSession({ ...current, token });
}

export type AuthFailure =
  | "cancelled"
  | "unsupported"
  | "not_configured"
  | "rejected"
  | "already_linked"
  | "offline"
  | "unknown";

export class AuthError extends Error {
  constructor(readonly reason: AuthFailure) {
    super(reason);
    this.name = "AuthError";
  }
}

/** iOS/Android both need a platform authenticator; older devices have none. */
export function isPasskeySupported(): boolean {
  return passkeys.isSupported();
}

export async function isAppleSupported(): Promise<boolean> {
  return (
    Platform.OS === "ios" && (await AppleAuthentication.isAvailableAsync())
  );
}

/**
 * An API failure as an auth failure.
 *
 * Exported because screens that call `/v1/auth/*` directly need it too: every
 * `AuthFailure` has an `auth.error.*` string, while a raw `ApiErrorCode` like
 * `not_found` does not, and would render as a missing key.
 */
export function authFailureFrom(error: unknown): AuthFailure {
  if (error instanceof ApiError) {
    if (error.code === "not_found") return "not_configured";
    if (error.code === "unauthorized") return "rejected";
    if (error.code === "offline") return "offline";
    return "unknown";
  }
  return "unknown";
}

/** Sent with register calls so the credential list can say which device it is. */
function deviceLabel(): string {
  return Platform.OS === "ios"
    ? "iPhone"
    : Platform.OS === "android"
      ? "Android"
      : "Device";
}

async function fetchOptions(path: string): Promise<Record<string, unknown>> {
  const response = await apiRequest(path, {
    method: "POST",
    // Present when adding a credential to an account already signed in; absent
    // when this is a brand-new account.
    token: readSessionSync()?.token ?? null,
    schema: PasskeyOptionsResponseSchema,
  });
  return response.options;
}

/**
 * Create a passkey.
 *
 * Signed out this makes a new account; signed in it adds another way into the
 * existing one. The server decides which from the token, so the app does not
 * have to hold two nearly identical flows.
 */
export async function registerPasskey(): Promise<Session> {
  if (!isPasskeySupported()) throw new AuthError("unsupported");

  let options: Record<string, unknown>;
  try {
    options = await fetchOptions("/v1/auth/passkey/register/options");
  } catch (error) {
    throw new AuthError(authFailureFrom(error));
  }

  let credential;
  try {
    credential = await passkeys.create(
      options as unknown as Parameters<typeof passkeys.create>[0],
    );
  } catch {
    // The native sheet throws on cancel as well as on failure, and does not
    // reliably distinguish them. Cancel is overwhelmingly the common case, and
    // treating a cancel as an error would put a red banner on the screen every
    // time someone changes their mind.
    throw new AuthError("cancelled");
  }
  if (!credential) throw new AuthError("cancelled");

  try {
    const session = await apiRequest("/v1/auth/passkey/register/verify", {
      method: "POST",
      body: { credential, label: deviceLabel() },
      token: readSessionSync()?.token ?? null,
      schema: SessionSchema,
    });
    saveSession(session);
    return session;
  } catch (error) {
    throw new AuthError(authFailureFrom(error));
  }
}

/**
 * Sign in with an existing passkey.
 *
 * No username field anywhere: the credentials are discoverable, so the system
 * sheet already knows which accounts this device holds.
 */
export async function signInWithPasskey(): Promise<Session> {
  if (!isPasskeySupported()) throw new AuthError("unsupported");

  let options: Record<string, unknown>;
  try {
    options = await fetchOptions("/v1/auth/passkey/login/options");
  } catch (error) {
    throw new AuthError(authFailureFrom(error));
  }

  let credential;
  try {
    credential = await passkeys.get(
      options as unknown as Parameters<typeof passkeys.get>[0],
    );
  } catch {
    throw new AuthError("cancelled");
  }
  if (!credential) throw new AuthError("cancelled");

  try {
    const session = await apiRequest("/v1/auth/passkey/login/verify", {
      method: "POST",
      body: { credential },
      schema: SessionSchema,
    });
    saveSession(session);
    return session;
  } catch (error) {
    throw new AuthError(authFailureFrom(error));
  }
}

/**
 * Sign in with Apple.
 *
 * Only the identity token is sent on. We do not request name or email scopes —
 * xrend has no use for either, and not asking is simpler than promising not to
 * keep them.
 */
export async function signInWithApple(): Promise<Session> {
  if (!(await isAppleSupported())) throw new AuthError("unsupported");

  let identityToken: string | null;
  try {
    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [],
    });
    identityToken = credential.identityToken;
  } catch (error) {
    const code = (error as { code?: string }).code;
    throw new AuthError(
      code === "ERR_REQUEST_CANCELED" ? "cancelled" : "unknown",
    );
  }
  if (!identityToken) throw new AuthError("unknown");

  try {
    const session = await apiRequest("/v1/auth/apple", {
      method: "POST",
      body: { identityToken },
      token: readSessionSync()?.token ?? null,
      schema: SessionSchema,
    });
    saveSession(session);
    return session;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      throw new AuthError("already_linked");
    }
    throw new AuthError(authFailureFrom(error));
  }
}

// ---------------------------------------------------------------------------
// Development bypass
//
// A simulator has no usable authenticator: passkeys need Associated Domains
// pointing at a real HTTPS host serving an apple-app-site-association, and Sign
// in with Apple needs a provisioned bundle. Without this there is no way past
// the sign-in screen locally.
// ---------------------------------------------------------------------------

/**
 * Two independent gates, because this hands out an account for a string:
 *
 *   1. `__DEV__` — false in any release build, so the call below can never run.
 *   2. `EXPO_PUBLIC_DEV_AUTH_SECRET` — must be set in `.env.local`, git-ignored.
 *
 * The server gates independently on `DEV_AUTH_SECRET`, and that is the gate that
 * matters: it does not depend on build tooling behaving a particular way.
 *
 * As a bonus, the `__DEV__ &&` fold means this function minifies to `return
 * false` and `devSignIn` below is eliminated with it — verified against a
 * clean-cache release export, neither the secret nor `/v1/auth/dev` appears in
 * the output. Treat that as a nice property, not as the security boundary.
 *
 * Never put a production value in an `EXPO_PUBLIC_*` variable regardless — they
 * are inlined into the bundle. There should be no production value to put.
 */
export function isDevSignInAvailable(): boolean {
  return __DEV__ && Boolean(process.env.EXPO_PUBLIC_DEV_AUTH_SECRET);
}

/**
 * Sign in as a fixed development account.
 *
 * Deterministic per `slot`, so a reinstall lands back on the same account with
 * the same posts instead of leaving throwaways behind. Different slots give you
 * two accounts at once — useful for testing reactions between users.
 */
export async function devSignIn(slot = "default"): Promise<Session> {
  if (!isDevSignInAvailable()) throw new AuthError("unsupported");

  try {
    const session = await apiRequest("/v1/auth/dev", {
      method: "POST",
      body: { secret: process.env.EXPO_PUBLIC_DEV_AUTH_SECRET, as: slot },
      schema: SessionSchema,
    });
    saveSession(session);
    return session;
  } catch (error) {
    throw new AuthError(authFailureFrom(error));
  }
}
