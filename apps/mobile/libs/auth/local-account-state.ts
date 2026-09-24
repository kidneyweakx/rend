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
import type { CupsState } from "@repo/core";
import { CUP_DRAFT_KEY_PREFIX } from "../cups/draft";
import {
  clearAvoidRulesSync,
  clearCupsSync,
  readCupsSync,
  type SyncKeyValueStore,
} from "../cups/store";
import { clearDeviceSourcesSync } from "../fediverse/device-sources";

export interface LocalAccountStateDependencies {
  /** The profile-keyed cup and avoid-rule store. */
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
 * untouched. The SQLite portion — which includes info subscriptions and the
 * inbox — deliberately delegates to `clearProfile()` so this boundary stays
 * aligned with the algorithm schema as it grows.
 */
export async function clearLocalAccountState(
  profileKey: string,
  { prefs, viewport, db }: LocalAccountStateDependencies,
): Promise<void> {
  clearCupsSync(prefs, profileKey);
  clearAvoidRulesSync(prefs, profileKey);
  // The reading list this phone fetched on the account's behalf. Leaving it
  // would hand the next person to sign in here the previous one's follows.
  clearDeviceSourcesSync(prefs, profileKey);
  clearProfileViewports(viewport, profileKey);
  await clearProfile(db, profileKey);
}

export interface ResetAlgorithmDependencies extends LocalAccountStateDependencies {
  /** The `xrend.cache` instance, which holds unapplied recipe drafts. */
  cache: ProfileKeyStore;
  /** 「日常杯」, translated at the edge (rule 11). */
  defaultCupName: string;
  newCupId?: () => string;
  now?: () => number;
}

/**
 * 「重置我的演算法」 (§13.3) for one profile, on this device.
 *
 * Everything §13.3 lists goes: cups, toppings, avoids, info subscriptions,
 * reservoir, embeddings, inbox, cursors, viewports, cooldown hashes and
 * histories — which is `clearLocalAccountState()` exactly, plus the recipe
 * drafts in `cache` that would otherwise resurrect a deleted recipe as a
 * 「恢復未套用的調整」 banner. Then one empty 日常杯 is rebuilt, because a
 * profile with no cup is not a state any screen can draw.
 *
 * Takes no API client, on purpose: following, source subscriptions, blocks and
 * the account are server state that §13.3 says a reset must not touch, and the
 * simplest way to be sure it cannot is for it to have no way to ask.
 */
export async function resetLocalAlgorithm(
  profileKey: string,
  { cache, defaultCupName, newCupId, now, ...stores }: ResetAlgorithmDependencies,
): Promise<CupsState> {
  await clearLocalAccountState(profileKey, stores);

  const draftPrefix = `${CUP_DRAFT_KEY_PREFIX}${profileKey}.`;
  for (const key of cache.getAllKeys()) {
    if (key.startsWith(draftPrefix)) cache.remove(key);
  }

  return readCupsSync(stores.prefs, profileKey, {
    defaultCupName,
    newCupId,
    now,
  });
}
