// The auth wire contract.
//
// xrend has two ways in and no passwords:
//
//   passkey  the default. A platform authenticator, synced through iCloud
//            Keychain or Google Password Manager, so a new device restores the
//            same account without anyone typing anything.
//   apple    Sign in with Apple, including Hide My Email.
//
// Neither one makes the account less anonymous. The handle is still derived from
// a random user id, we never store an email, and Apple's `sub` is opaque and
// per-app. What they buy is *recovery* — before this, losing the device lost the
// account.
//
// A user can hold several credentials at once (a passkey per device plus Apple),
// which is what makes "I got a new phone" survivable.

import * as v from 'valibot';

export const AUTH_METHODS = ['passkey', 'apple'] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

export const AuthMethodSchema = v.picklist(AUTH_METHODS);

/**
 * How long a WebAuthn challenge stays usable.
 *
 * Long enough for Face ID plus a moment of confusion, short enough that a
 * captured challenge is worthless. Challenges are also single-use server-side.
 */
export const AUTH_CHALLENGE_TTL_MS = 3 * 60 * 1000;

/**
 * How long a credential's name may be.
 *
 * Long enough for 「阿嬤家那支舊手機」, short enough to stay on one line. The
 * Settings list is the only place it is ever shown — it is not sent to the
 * authenticator, and it does not federate.
 */
export const CREDENTIAL_LABEL_MAX = 60;

/**
 * The credential rows Settings lists so someone can see — and revoke — the
 * devices that can get into their account.
 */
export const AuthCredentialSchema = v.object({
  id: v.string(),
  method: AuthMethodSchema,
  /** What the owner named it, the label the device offered, or `null` for neither. */
  label: v.nullable(v.string()),
  createdAt: v.pipe(v.number(), v.integer()),
  /** True for the credential used in the current session. Cannot be revoked. */
  current: v.boolean(),
});

export const AuthCredentialListSchema = v.object({
  credentials: v.array(AuthCredentialSchema),
});

/**
 * `PATCH /v1/auth/credentials/:id` — rename one credential.
 *
 * Renaming exists because revoking is irreversible and the default names do not
 * distinguish anything: three rows saying "iPhone" cannot tell you which one is
 * the phone you lost. Nothing about the credential itself changes — this is a
 * note the owner writes to their future self.
 *
 * Blank means *no* name. The server folds it back to `null` so the row falls
 * back to naming the method, rather than printing an empty line where a name
 * should be.
 */
export const AuthCredentialRenameInputSchema = v.object({
  label: v.nullable(v.pipe(v.string(), v.maxLength(CREDENTIAL_LABEL_MAX))),
});

// WebAuthn option and response objects are large, deeply nested, and defined by
// the spec rather than by us. Validating their exact shape here would duplicate
// what @simplewebauthn already does far more carefully on the server, so these
// two pass through as opaque JSON and the ceremony library is the authority.
const PassthroughJson = v.record(v.string(), v.unknown());

export const PasskeyOptionsResponseSchema = v.object({
  /** Feed straight into `create()` / `get()` on the device. */
  options: PassthroughJson,
});

export const PasskeyRegisterInputSchema = v.object({
  credential: PassthroughJson,
  /** Shown in the credential list, e.g. "iPhone". Never sent anywhere else. */
  label: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(CREDENTIAL_LABEL_MAX))), null),
});

export const PasskeyLoginInputSchema = v.object({
  credential: PassthroughJson,
});

export const AppleLoginInputSchema = v.object({
  /** The JWT from `expo-apple-authentication`. Verified against Apple's JWKS. */
  identityToken: v.pipe(v.string(), v.minLength(1)),
});

/**
 * What `DELETE /v1/account` actually removed.
 *
 * `complete` remains on the wire for compatibility with builds from before the
 * D1 migration. Indexed cleanup is exhaustive now, so a successful response is
 * always complete.
 */
export const AccountDeletionSchema = v.object({
  complete: v.boolean(),
  posts: v.pipe(v.number(), v.integer(), v.minValue(0)),
  reactions: v.pipe(v.number(), v.integer(), v.minValue(0)),
  reports: v.pipe(v.number(), v.integer(), v.minValue(0)),
  blocks: v.pipe(v.number(), v.integer(), v.minValue(0)),
  topicLinks: v.pipe(v.number(), v.integer(), v.minValue(0)),
  credentials: v.pipe(v.number(), v.integer(), v.minValue(0)),
  followers: v.pipe(v.number(), v.integer(), v.minValue(0)),
  subscriptions: v.pipe(v.number(), v.integer(), v.minValue(0)),
  linkedAccounts: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

export type AccountDeletion = v.InferOutput<typeof AccountDeletionSchema>;
export type AuthCredential = v.InferOutput<typeof AuthCredentialSchema>;
export type AuthCredentialList = v.InferOutput<typeof AuthCredentialListSchema>;
export type AuthCredentialRenameInput = v.InferOutput<typeof AuthCredentialRenameInputSchema>;
export type PasskeyOptionsResponse = v.InferOutput<typeof PasskeyOptionsResponseSchema>;
export type PasskeyRegisterInput = v.InferOutput<typeof PasskeyRegisterInputSchema>;
export type PasskeyLoginInput = v.InferOutput<typeof PasskeyLoginInputSchema>;
export type AppleLoginInput = v.InferOutput<typeof AppleLoginInputSchema>;
