// The app's one entry point for device fetching.
//
// Single-flight per profile: the feed's focus refresh, pull-to-refresh and the
// settings screen's "check now" all end up here, and three overlapping runs
// would be three knocks on the same doors. A run started for one profile is
// never allowed to write into another — the same guard the candidate sync has.
//
// This file touches native modules (MMKV, SQLite); the logic it wires together
// lives in `device-fetch.ts`, which is what the tests exercise.

import { isGuestProfileKey, localProfileKey, openAlgorithmDatabase } from '../algorithm';
import { prefs, readBoolean } from '../storage';
import { PREF_KEYS } from '../storage/keys';
import {
  applyDeviceRead,
  readDeviceSourceStates,
  runDeviceFetch,
  type DeviceFetchSummary,
} from './device-fetch';
import { readDeviceSourcesSync, type DeviceSource } from './device-sources';
import type { SourceRead } from '@repo/core';

type Listener = () => void;

let inFlight: { profileKey: string; promise: Promise<DeviceFetchSummary | null> } | null = null;
const listeners = new Set<Listener>();

/** Settings rows re-read their status when a run lands. */
export function onDeviceFetch(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A settings screen that failed to re-render is not the feed's problem.
    }
  }
}

function signedIn(): boolean {
  return !isGuestProfileKey(localProfileKey(prefs));
}

/**
 * 暴力模式 is an account setting the server holds; `prefs` mirrors it so the
 * red theme is on frame 1. A guest never has it, whatever the mirror says.
 */
function allowRaw(): boolean {
  return signedIn() && readBoolean(prefs, PREF_KEYS.violentMode, false);
}

export function syncDeviceSources({ force = false }: { force?: boolean } = {}): Promise<
  DeviceFetchSummary | null
> {
  const profileKey = localProfileKey(prefs);
  if (inFlight && inFlight.profileKey === profileKey) return inFlight.promise;

  const sources = readDeviceSourcesSync(prefs, profileKey);
  if (sources.length === 0) return Promise.resolve(null);

  const promise = (async () => {
    try {
      const db = await openAlgorithmDatabase();
      return await runDeviceFetch({
        db,
        profileKey,
        sources,
        allowRaw: allowRaw(),
        force,
        isCurrent: () => localProfileKey(prefs) === profileKey,
      });
    } catch {
      // A broken database is reported by the feed's own read. The fetcher's job
      // was to add supply, and not adding any is a safe failure.
      return null;
    } finally {
      notify();
    }
  })().finally(() => {
    if (inFlight?.promise === promise) inFlight = null;
  });
  inFlight = { profileKey, promise };
  return promise;
}

/** Import straight from a probe's read when a source is added. */
export async function importProbeRead(source: DeviceSource, read: SourceRead): Promise<void> {
  const profileKey = localProfileKey(prefs);
  const db = await openAlgorithmDatabase();
  const previous = (await readDeviceSourceStates(db, profileKey)).get(source.id) ?? null;
  await applyDeviceRead({
    db,
    profileKey,
    source,
    read,
    previous,
    allowRaw: allowRaw(),
    now: Date.now(),
    isCurrent: () => localProfileKey(prefs) === profileKey,
  });
  notify();
}
