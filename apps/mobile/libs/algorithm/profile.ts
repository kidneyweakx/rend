// `localProfileKey` — the namespace every piece of algorithm state hangs off.
//
// §6.1: account A and account B never read each other's rows, and neither does
// a guest and the account they later sign into. The key is derived from the
// account id when signed in, and from an install id that exists only on this
// device when browsing as a guest.
//
// ## Why this file imports no native module
//
// MMKV cannot be loaded by `bun test` (it is a Nitro module, and the package
// does not even parse outside Metro), so every function here takes the store it
// reads. `libs/storage`'s `prefs` and `viewport` are what the app passes; the
// tests pass a plain object. Same dependency-injection reason as
// `AlgorithmDatabase` — a namespace boundary that cannot be tested is a
// namespace boundary you find out about from a bug report.

import { SessionSchema } from "@repo/core";
import * as v from "valibot";
import { PREF_KEYS, viewportProfilePrefix } from "../storage/keys";
import { ALGORITHM_CACHE_TABLES, ALGORITHM_TABLES } from "./schema";
import type { AlgorithmDatabase } from "./types";

/**
 * The slice of MMKV this file needs.
 *
 * `MMKV` satisfies it structurally, so callers pass `prefs` / `viewport`
 * directly.
 */
export interface ProfileKeyStore {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): unknown;
  getAllKeys(): string[];
}

export const ACCOUNT_PROFILE_PREFIX = "account:";
export const GUEST_PROFILE_PREFIX = "guest:";

export function accountProfileKey(userId: string): string {
  return `${ACCOUNT_PROFILE_PREFIX}${userId}`;
}

export function guestProfileKey(installId: string): string {
  return `${GUEST_PROFILE_PREFIX}${installId}`;
}

/** §6.1.1 only ever moves in one direction, and this is the direction's start. */
export function isGuestProfileKey(profileKey: string): boolean {
  return profileKey.startsWith(GUEST_PROFILE_PREFIX);
}

/**
 * Which namespace this device is reading right now. Synchronous.
 *
 * First paint depends on it: the cup's viewport is keyed by profile, so the key
 * has to be known during the same render that draws frame 1 — there is no point
 * at which awaiting it would be acceptable (rule 10).
 *
 * A device with no session is the guest namespace, whether or not 「先看看」 was
 * tapped. The guest flag decides what the *navigator* shows; it does not decide
 * whose rows these are, and treating "signed out" and "guest" as two namespaces
 * would mean the cups someone made before tapping 「先看看」 belonged to neither.
 */
export function localProfileKey(store: ProfileKeyStore): string {
  const session = readSession(store);
  if (session) return accountProfileKey(session.userId);
  return guestProfileKey(ensureInstallId(store));
}

/**
 * The guest install id, generated and persisted on first use.
 *
 * `newId` is injectable so the tests do not depend on which random source a
 * given runtime happens to have.
 */
export function ensureInstallId(
  store: ProfileKeyStore,
  newId: () => string = randomInstallId,
): string {
  const existing = store.getString(PREF_KEYS.installId);
  if (existing) return existing;

  const generated = newId();
  store.set(PREF_KEYS.installId, generated);
  return generated;
}

/**
 * 128 bits of opaque local id.
 *
 * Prefers the platform CSPRNG, and falls back to `Math.random` when there is no
 * `crypto` global — Hermes does not guarantee one, and the fallback is honest
 * here in a way it would not be for a token: this value never leaves the device
 * and only has to be unique against the same device's own past installs. It is
 * not a secret and nothing authenticates with it.
 */
function randomInstallId(): string {
  const source = (globalThis as { crypto?: { randomUUID?: () => string } })
    .crypto;
  const uuid = source?.randomUUID?.();
  if (uuid) return uuid.replace(/-/g, "");

  let id = "";
  while (id.length < 32) {
    id += Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, "0");
  }
  return id.slice(0, 32);
}

/**
 * Drop every algorithm row belonging to one profile.
 *
 * Two callers, both of which have to be complete rather than best-effort:
 * account deletion (§6.1 — deleting the account must delete this device's
 * namespace) and 「重置我的演算法」 (§13.3). Left partial, the next sign-in on
 * this device would read half of somebody's reservoir back.
 *
 * SQLite only. Viewports live in MMKV — `clearProfileViewports()` below — and
 * cups / avoids live in `prefs`, which is another task's file.
 */
export async function clearProfile(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const table of ALGORITHM_TABLES) {
      await db.runAsync(`DELETE FROM ${table} WHERE profile_key = ?`, [
        profileKey,
      ]);
    }
  });
}

/**
 * Drop only regenerable algorithm state for Settings → Clear cache.
 *
 * Recipes, avoids, info subscriptions and inbox items are user-declared or
 * user-visible state, so they are deliberately outside this set. Account
 * deletion and Reset algorithm use `clearProfile()` instead.
 */
export async function clearProfileCache(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const table of ALGORITHM_CACHE_TABLES) {
      await db.runAsync(`DELETE FROM ${table} WHERE profile_key = ?`, [
        profileKey,
      ]);
    }
  });
}

/**
 * Drop this profile's stored screenfuls.
 *
 * Prefix scan rather than a stored index of cup ids: the cups themselves live
 * in `prefs` and a reset has to work even when that list is already gone.
 */
export function clearProfileViewports(
  store: ProfileKeyStore,
  profileKey: string,
): void {
  const prefix = viewportProfilePrefix(profileKey);
  for (const key of store.getAllKeys()) {
    if (key.startsWith(prefix)) store.remove(key);
  }
}

function readSession(store: ProfileKeyStore): { userId: string } | null {
  const raw = store.getString(PREF_KEYS.session);
  if (!raw) return null;
  try {
    const parsed = v.safeParse(SessionSchema, JSON.parse(raw));
    return parsed.success ? parsed.output : null;
  } catch {
    // A half-written session is not an account. Falling through to the guest
    // namespace is the safe direction: it shows an empty reservoir rather than
    // handing someone else's rows to whoever this turns out to be.
    return null;
  }
}
