// MMKV, split into three instances on purpose:
//
//   xrend.prefs  the session token and the user's choices — clearing the cache
//               must never log anyone out
//   xrend.cache  the feed snapshot and the compose draft — safe to wipe
//   xrend.viewport  「你剛剛在看哪裡」 — one cup's current screenful (§13.1)
//
// MMKV is synchronous, which is the whole reason rule 10 is achievable here:
// a screen can seed `useState` from the last snapshot inside the initialiser and
// paint real content on frame 1, with no `await` between mount and first paint.
//
// Requires a native build (`bun run ios` / `bun run android`) — MMKV is a Nitro
// module and does not exist in Expo Go.

import { createMMKV, type MMKV } from 'react-native-mmkv';
import * as v from 'valibot';

export const prefs: MMKV = createMMKV({ id: 'xrend.prefs' });
export const cache: MMKV = createMMKV({ id: 'xrend.cache' });

/**
 * 「你剛剛在看哪裡」 — up to 20 posts per (profile, cup), and nothing else.
 *
 * Its own instance because it is neither of the other two. It is not a
 * preference, and it is not a cache of something SQLite also holds: §13.1's
 * rule is that the two storage layers must not overlap semantically, and the
 * reservoir deliberately keeps **no** competing "last ranked result". So the
 * viewport has nothing to reconcile against on a warm start — it is simply what
 * the first frame draws, and the next sync patches withdrawn ids out of it in
 * place. A post disappearing from under you is an honest event, not a cache bug.
 *
 * Kept out of `cache` because 清掉快取 must not lose your place mid-scroll, and
 * out of `prefs` because it is not something the user declared.
 */
export const viewport: MMKV = createMMKV({ id: 'xrend.viewport' });

export function readString(store: MMKV, key: string): string | null {
  return store.getString(key) ?? null;
}

export function writeString(store: MMKV, key: string, value: string | null): void {
  if (value === null) store.remove(key);
  else store.set(key, value);
}

export function readBoolean(store: MMKV, key: string, fallback: boolean): boolean {
  return store.getBoolean(key) ?? fallback;
}

/**
 * Read a JSON value and *validate* it before handing it back.
 *
 * A stale snapshot from a previous app version is a real possibility, and
 * `JSON.parse(...) as T` would hand a half-shaped object to the render path.
 * Anything that fails the schema is dropped and treated as a cache miss.
 */
export function readJson<TSchema extends v.GenericSchema>(
  store: MMKV,
  key: string,
  schema: TSchema
): v.InferOutput<TSchema> | null {
  const raw = store.getString(key);
  if (!raw) return null;

  try {
    const parsed = v.safeParse(schema, JSON.parse(raw));
    if (parsed.success) return parsed.output;
  } catch {
    // Malformed JSON — fall through and drop it.
  }

  store.remove(key);
  return null;
}

export function writeJson(store: MMKV, key: string, value: unknown): void {
  store.set(key, JSON.stringify(value));
}

/** Settings → 清掉快取. Deliberately cannot touch `prefs`. */
export function clearCache(): void {
  cache.clearAll();
}

export type { MMKV };
