import { SessionSchema, type Session } from '@repo/core';
import { useMemo } from 'react';
import { useMMKVString } from 'react-native-mmkv';
import * as v from 'valibot';
import { prefs } from '../storage';
import { PREF_KEYS } from '../storage/keys';

/**
 * The signed-in account, reactive.
 *
 * Backed by MMKV's own change listener rather than a Context, so signing in from
 * the sign-in screen flips the root layout without a provider wrapping the tree
 * (rule 10: no new top-level Context for cross-screen state).
 *
 * The first read is synchronous, so the root layout can decide between the app
 * and the sign-in screen during its own render — no auth flash.
 */
export function useSession(): Session | null {
  const [raw] = useMMKVString(PREF_KEYS.session, prefs);

  return useMemo(() => {
    if (!raw) return null;
    try {
      const parsed = v.safeParse(SessionSchema, JSON.parse(raw));
      return parsed.success ? parsed.output : null;
    } catch {
      return null;
    }
  }, [raw]);
}
