import type { AvoidRule, CupsState } from "@repo/core";
import { useCallback } from "react";
import { useMMKVString } from "react-native-mmkv";
import { localProfileKey } from "../algorithm/profile";
import { pruneInfoSubscriptionsFor } from "../inbox/react";
import { prefs } from "../storage";
import {
  avoidRulesKey,
  cupsStateKey,
  readAvoidRulesSync,
  readCupsSync,
  writeAvoidRulesSync,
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
      // §7.5: a topping or cup that is gone takes its inbox bell with it. Run
      // on every save, so no path that removes one can forget to.
      pruneInfoSubscriptionsFor(profileKey, next);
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

/**
 * The device-global avoid rules (§7.3), reactive the same way as `useCups`.
 *
 * The feedback sheet, the avoid settings page and the cup editor's preview all
 * read these; a rule added in one has to be visible in the others without a
 * remount.
 */
export function useAvoidRules() {
  const profileKey = localProfileKey(prefs);
  const [serialized, setSerialized] = useMMKVString(
    avoidRulesKey(profileKey),
    prefs,
  );
  const avoids = readAvoidRulesSync(prefs, profileKey);

  const save = useCallback(
    (next: readonly AvoidRule[]) => {
      writeAvoidRulesSync(prefs, profileKey, next);
      setSerialized(JSON.stringify(next));
    },
    [profileKey, setSerialized],
  );

  void serialized;

  return { avoids, profileKey, save };
}
