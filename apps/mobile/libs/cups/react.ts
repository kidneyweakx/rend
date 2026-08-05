import type { CupsState } from "@repo/core";
import { useCallback } from "react";
import { useMMKVString } from "react-native-mmkv";
import { localProfileKey } from "../algorithm/profile";
import { prefs } from "../storage";
import {
  cupsStateKey,
  readCupsSync,
  writeCupsSync,
} from "./store";

/** Reactive edge around the synchronous, profile-keyed CupsState store. */
export function useCups() {
  const profileKey = localProfileKey(prefs);
  const key = cupsStateKey(profileKey);
  // The hook is the invalidation signal; the validated store read remains the
  // source of truth and repairs malformed persisted state on the same render.
  const [serialized, setSerialized] = useMMKVString(key, prefs);
  const state = readCupsSync(prefs, profileKey);

  const save = useCallback(
    (next: CupsState) => {
      writeCupsSync(prefs, profileKey, next);
      setSerialized(JSON.stringify(next));
    },
    [profileKey, setSerialized],
  );

  const selectCup = useCallback(
    (cupId: string) => {
      if (!state.cups.some((cup) => cup.id === cupId)) return false;
      if (state.activeCupId === cupId) return true;
      save({ ...state, activeCupId: cupId });
      return true;
    },
    [save, state],
  );

  // Keep `serialized` in the dependency graph as the MMKV update signal. The
  // validated synchronous read above deliberately owns the returned value.
  void serialized;

  return {
    activeCup:
      state.cups.find((cup) => cup.id === state.activeCupId) ?? state.cups[0],
    profileKey,
    save,
    selectCup,
    state,
  };
}
