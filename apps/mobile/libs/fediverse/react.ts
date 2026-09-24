// Reactive edges around the device-source list and its run state.
//
// The list is MMKV (synchronous, so a settings screen draws it on frame 1);
// the run state is SQLite (asynchronous, so the status line under each row
// fills in a moment later and says nothing until it does — rule 8, no guessed
// "checked just now").

import { useCallback, useEffect, useState } from 'react';
import { useMMKVString } from 'react-native-mmkv';
import { localProfileKey, openAlgorithmDatabase } from '../algorithm';
import { useSession } from '../auth/use-session';
import { prefs } from '../storage';
import {
  forgetDeviceSource,
  readDeviceSourceStates,
  type DeviceSourceState,
} from './device-fetch';
import {
  deviceSourcesKey,
  fetchModeKey,
  readDeviceSourcesSync,
  readFetchModeSync,
  removeDeviceSourceSync,
  writeFetchModeSync,
  type DeviceSource,
  type FetchMode,
} from './device-sources';
import { onDeviceFetch } from './runner';

export function useDeviceSources(): {
  profileKey: string;
  sources: DeviceSource[];
  remove: (id: string) => Promise<void>;
} {
  const profileKey = localProfileKey(prefs);
  // The hook is the change signal; the validated read is the value.
  const [serialized] = useMMKVString(deviceSourcesKey(profileKey), prefs);
  void serialized;
  const sources = readDeviceSourcesSync(prefs, profileKey);

  const remove = useCallback(
    async (id: string) => {
      removeDeviceSourceSync(prefs, profileKey, id);
      const db = await openAlgorithmDatabase();
      await forgetDeviceSource(db, profileKey, id);
    },
    [profileKey],
  );

  return { profileKey, sources, remove };
}

/** Where a newly added source goes. A guest has only one answer. */
export function useFetchMode(): [FetchMode, (next: FetchMode) => void, boolean] {
  const session = useSession();
  const profileKey = localProfileKey(prefs);
  const [serialized] = useMMKVString(fetchModeKey(profileKey), prefs);
  void serialized;
  const signedIn = session !== null;
  const mode = readFetchModeSync(prefs, profileKey, { signedIn });
  const set = useCallback(
    (next: FetchMode) => writeFetchModeSync(prefs, profileKey, next),
    [profileKey],
  );
  return [mode, set, signedIn];
}

/** Run state per source id; `null` until SQLite has answered. */
export function useDeviceSourceStates(): Map<string, DeviceSourceState> | null {
  const profileKey = localProfileKey(prefs);
  const [states, setStates] = useState<Map<string, DeviceSourceState> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void openAlgorithmDatabase()
        .then((db) => readDeviceSourceStates(db, profileKey))
        .then((next) => {
          if (!cancelled) setStates(next);
        })
        .catch(() => {
          if (!cancelled) setStates(new Map());
        });
    };
    load();
    const unsubscribe = onDeviceFetch(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [profileKey]);

  return states;
}
