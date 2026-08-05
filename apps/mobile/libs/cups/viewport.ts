// The first-paint window for one profile and cup.
//
// This is intentionally separate from the SQLite reservoir. It stores only
// what was last visible, never candidate inventory, ranking history, or
// embeddings.

import { PostSchema, type Post } from "@repo/core";
import * as v from "valibot";
import { viewportKey, viewportProfilePrefix } from "../storage/keys";
import type { SyncKeyValueStore } from "./store";

export const MAX_VIEWPORT_POSTS = 20;

export interface ViewportInvalidation {
  postIds?: readonly string[];
  authorIds?: readonly string[];
}

export interface ProfileViewportStore extends SyncKeyValueStore {
  getAllKeys(): string[];
}

export function readViewportSync(
  store: SyncKeyValueStore,
  profileKey: string,
  cupId: string,
): Post[] {
  const key = viewportKey(profileKey, cupId);
  const raw = store.getString(key);
  if (raw === null || raw === undefined) return [];

  let encoded: unknown;
  try {
    encoded = JSON.parse(raw);
  } catch {
    store.remove(key);
    return [];
  }

  if (!Array.isArray(encoded)) {
    store.remove(key);
    return [];
  }

  const valid: Post[] = [];
  for (const candidate of encoded) {
    const parsed = v.safeParse(PostSchema, candidate);
    if (parsed.success) valid.push(parsed.output);
    if (valid.length === MAX_VIEWPORT_POSTS) break;
  }

  // Normalize a valid-but-stale row set in place, including the hard cap. This
  // keeps a future read just as bounded as this one while preserving every
  // valid row in its original order.
  if (JSON.stringify(valid) !== JSON.stringify(encoded)) {
    store.set(key, JSON.stringify(valid));
  }
  return valid;
}

export function writeViewportSync(
  store: SyncKeyValueStore,
  profileKey: string,
  cupId: string,
  posts: readonly Post[],
): Post[] {
  const valid: Post[] = [];
  for (const candidate of posts) {
    const parsed = v.safeParse(PostSchema, candidate);
    if (parsed.success) valid.push(parsed.output);
    if (valid.length === MAX_VIEWPORT_POSTS) break;
  }

  store.set(viewportKey(profileKey, cupId), JSON.stringify(valid));
  return valid;
}

export function patchViewportSync(
  store: SyncKeyValueStore,
  profileKey: string,
  cupId: string,
  invalidation: ViewportInvalidation,
): Post[] {
  const posts = readViewportSync(store, profileKey, cupId);
  const postIds = new Set(invalidation.postIds ?? []);
  const authorIds = new Set(invalidation.authorIds ?? []);
  const remaining = posts.filter(
    (post) => !postIds.has(post.id) && !authorIds.has(post.author.id),
  );

  if (remaining.length !== posts.length) {
    writeViewportSync(store, profileKey, cupId, remaining);
  }
  return remaining;
}

/** Patch every cup's first-paint window after a server withdrawal. */
export function patchProfileViewportsSync(
  store: ProfileViewportStore,
  profileKey: string,
  invalidation: ViewportInvalidation,
): void {
  const prefix = viewportProfilePrefix(profileKey);
  for (const key of store.getAllKeys()) {
    if (!key.startsWith(prefix)) continue;
    patchViewportSync(
      store,
      profileKey,
      key.slice(prefix.length),
      invalidation,
    );
  }
}

export function clearViewportSync(
  store: SyncKeyValueStore,
  profileKey: string,
  cupId: string,
): void {
  store.remove(viewportKey(profileKey, cupId));
}

export const readViewport = readViewportSync;
export const writeViewport = writeViewportSync;
export const patchViewport = patchViewportSync;
export const clearViewport = clearViewportSync;
