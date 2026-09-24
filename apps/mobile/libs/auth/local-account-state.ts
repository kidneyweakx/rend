// Local account cleanup for this device.
//
// The account's server state and this device's local profile are separate
// things. Account deletion must remove the latter too, but this module must be
// usable from Bun tests, so the native MMKV and SQLite adapters stay outside it.

import {
  clearProfile,
  clearProfileViewports,
  type ProfileKeyStore,
} from "../algorithm/profile";
import type { AlgorithmDatabase } from "../algorithm/types";
import {
  clearAvoidRulesSync,
  clearCupsSync,
  clearInfoSubscriptionsSync,
  type SyncKeyValueStore,
} from "../cups/store";
import { clearDeviceSourcesSync } from "../fediverse/device-sources";

export interface LocalAccountStateDependencies {
  /** The profile-keyed cup, avoid-rule, and info-subscription store. */
  prefs: SyncKeyValueStore;
  /** The profile-keyed first-paint viewport store. */
  viewport: ProfileKeyStore;
  /** The native-free database surface used by `clearProfile`. */
  db: AlgorithmDatabase;
}

/**
 * Remove one profile's complete local namespace from this device.
 *
 * Server-owned state, unrelated preferences, and every other profile remain
 * untouched. The SQLite portion deliberately delegates to `clearProfile()` so
 * this boundary stays aligned with the algorithm schema as it grows.
 */
export async function clearLocalAccountState(
  profileKey: string,
  { prefs, viewport, db }: LocalAccountStateDependencies,
): Promise<void> {
  clearCupsSync(prefs, profileKey);
  clearAvoidRulesSync(prefs, profileKey);
  clearInfoSubscriptionsSync(prefs, profileKey);
  // The reading list this phone fetched on the account's behalf. Leaving it
  // would hand the next person to sign in here the previous one's follows.
  clearDeviceSourcesSync(prefs, profileKey);
  clearProfileViewports(viewport, profileKey);
  await clearProfile(db, profileKey);
}
