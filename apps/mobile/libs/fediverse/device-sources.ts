// Sources this phone reads by itself — the RSS-reader half of 聯邦訂閱.
//
// There are two ways a fediverse source reaches the feed:
//
//   device  This list. The phone asks the remote server directly, runs the same
//           import policy the server would (`prepareRemoteNote` in core), and
//           writes what passes into its own reservoir. xrend's server never
//           learns the list exists.
//   server  A subscription registered with xrend (`POST /v1/sources`). The
//           Worker's cron polls it once for everybody who subscribed, and the
//           posts come down the Candidate API like any other supply.
//
// Device is the default. The trade is stated in the settings screen rather than
// here, but in short: device keeps the reading list private and works for a
// guest, at the cost of this phone's battery and of the remote server seeing
// this phone's IP address; server shares one poll among everybody and keeps
// going while the app is closed, at the cost of xrend knowing what you follow.
//
// The list is user-declared state, so it lives in `prefs` (never cleared by
// "clear cache") and is keyed by `localProfileKey` like cups and avoids are:
// account A never reads account B's reading list. The per-source run state —
// when it last ran, what went wrong — is regenerable and lives in SQLite.
//
// Like `libs/cups/store.ts`, this takes a structural store so `bun test` can
// run it without MMKV.

import {
  PostCategorySchema,
  SourceRefSchema,
  sourceId,
  type PostCategory,
  type SourceRef,
} from '@repo/core';
import * as v from 'valibot';

export interface SyncKeyValueStore {
  getString(key: string): string | null | undefined;
  set(key: string, value: string): void;
  remove(key: string): unknown;
}

/**
 * How many sources one phone reads.
 *
 * A cap because every entry is a request on some foreground sync, and a reader
 * with two hundred subscriptions would be a phone that spends its battery
 * polling strangers' servers. Forty is far more than anyone reads closely, and
 * the per-run budget in `device-fetch.ts` still decides how many run at once.
 */
export const DEVICE_SOURCES_MAX = 40;

export const DeviceSourceSchema = v.object({
  /** `sourceId(source)` — the same id the server would use for it. */
  id: v.string(),
  source: SourceRefSchema,
  /**
   * Declared by the person who added it, never inferred — same rule as a server
   * subscription. On the device nobody else shares the source, so there is no
   * "first registrant decides"; the only registrant is you.
   */
  category: PostCategorySchema,
  addedAt: v.pipe(v.number(), v.integer()),
});

export type DeviceSource = v.InferOutput<typeof DeviceSourceSchema>;

const DeviceSourcesSchema = v.array(DeviceSourceSchema);

export const DEVICE_SOURCES_KEY_PREFIX = 'fediverse.deviceSources.v1.';
export const FETCH_MODE_KEY_PREFIX = 'fediverse.fetchMode.v1.';

export function deviceSourcesKey(profileKey: string): string {
  return `${DEVICE_SOURCES_KEY_PREFIX}${profileKey}`;
}

export function fetchModeKey(profileKey: string): string {
  return `${FETCH_MODE_KEY_PREFIX}${profileKey}`;
}

/** Where a *new* source goes by default. Existing sources stay where they are. */
export type FetchMode = 'device' | 'server';

export const DEFAULT_FETCH_MODE: FetchMode = 'device';

/**
 * A guest has no account for the server to hold a subscription against, so a
 * guest's answer is always `device` whatever was stored.
 */
export function readFetchModeSync(
  store: SyncKeyValueStore,
  profileKey: string,
  { signedIn }: { signedIn: boolean }
): FetchMode {
  if (!signedIn) return 'device';
  const stored = store.getString(fetchModeKey(profileKey));
  return stored === 'server' || stored === 'device' ? stored : DEFAULT_FETCH_MODE;
}

export function writeFetchModeSync(
  store: SyncKeyValueStore,
  profileKey: string,
  mode: FetchMode
): void {
  store.set(fetchModeKey(profileKey), mode);
}

/**
 * The list, validated. A malformed value reads as empty rather than throwing:
 * the feed has to render, and "you have no device sources" is a true statement
 * about a list we cannot read. The raw value is left in place — nothing here
 * overwrites it until the person next changes the list.
 */
export function readDeviceSourcesSync(
  store: SyncKeyValueStore,
  profileKey: string
): DeviceSource[] {
  const raw = store.getString(deviceSourcesKey(profileKey));
  if (!raw) return [];
  try {
    const parsed = v.safeParse(DeviceSourcesSchema, JSON.parse(raw));
    if (!parsed.success) return [];
    // Re-derive the id rather than trusting the stored one, so a hand-edited or
    // older value cannot put two ids on one source.
    const seen = new Set<string>();
    return parsed.output.flatMap((entry) => {
      const id = sourceId(entry.source);
      if (seen.has(id)) return [];
      seen.add(id);
      return [{ ...entry, id }];
    });
  } catch {
    return [];
  }
}

export function writeDeviceSourcesSync(
  store: SyncKeyValueStore,
  profileKey: string,
  sources: readonly DeviceSource[]
): void {
  store.set(deviceSourcesKey(profileKey), JSON.stringify(sources));
}

export type AddDeviceSourceResult =
  | { ok: true; source: DeviceSource; sources: DeviceSource[] }
  | { ok: false; reason: 'duplicate' | 'full'; sources: DeviceSource[] };

export function addDeviceSourceSync(
  store: SyncKeyValueStore,
  profileKey: string,
  input: { source: SourceRef; category: PostCategory },
  now: number = Date.now()
): AddDeviceSourceResult {
  const sources = readDeviceSourcesSync(store, profileKey);
  const id = sourceId(input.source);
  if (sources.some((entry) => entry.id === id)) return { ok: false, reason: 'duplicate', sources };
  if (sources.length >= DEVICE_SOURCES_MAX) return { ok: false, reason: 'full', sources };

  const source: DeviceSource = { id, source: input.source, category: input.category, addedAt: now };
  const next = [...sources, source];
  writeDeviceSourcesSync(store, profileKey, next);
  return { ok: true, source, sources: next };
}

export function removeDeviceSourceSync(
  store: SyncKeyValueStore,
  profileKey: string,
  id: string
): DeviceSource[] {
  const next = readDeviceSourcesSync(store, profileKey).filter((entry) => entry.id !== id);
  writeDeviceSourcesSync(store, profileKey, next);
  return next;
}

/**
 * Account deletion: this profile's list goes with it.
 *
 * Not 「重置我的演算法」 — §13.3 keeps acquisition state (server following and
 * source subscriptions) through a reset, and a device source is the same kind
 * of thing kept in a different place.
 */
export function clearDeviceSourcesSync(store: SyncKeyValueStore, profileKey: string): void {
  store.remove(deviceSourcesKey(profileKey));
  store.remove(fetchModeKey(profileKey));
}
