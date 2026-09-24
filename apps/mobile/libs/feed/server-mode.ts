// The server's last word on 宵夜模式, mirrored into MMKV.
//
// Night mode is the server's call — the phone's clock has no vote (CLAUDE.md,
// rule 3). Every candidate sync carries the server's `mode`; this keeps the
// latest one so compose can offer the right categories on frame 1 without a
// request. It replaces the old first-page feed cache, which stopped being
// written when the feed moved to the local reservoir and had been quietly
// leaving compose on the device clock ever since.
//
// Stale after five minutes: 宵夜 starts at 23:00, and an answer from 22:58 says
// nothing about 23:03. Past that the device clock is the fallback, and the
// server's 422 is still the real gate either way.

import type { FeedMode } from '@repo/core';
import { cache } from '../storage';
import { CACHE_KEYS } from '../storage/keys';

export const SERVER_MODE_FRESH_MS = 5 * 60 * 1000;

export function writeServerModeSync(mode: FeedMode, at: number): void {
  cache.set(CACHE_KEYS.serverMode, JSON.stringify({ mode, at }));
}

/** The server's mode if it answered recently, else `null`. */
export function readServerModeSync(now: number = Date.now()): FeedMode | null {
  const raw = cache.getString(CACHE_KEYS.serverMode);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { mode?: unknown; at?: unknown };
    if (parsed.mode !== 'normal' && parsed.mode !== 'night_snack') return null;
    if (typeof parsed.at !== 'number' || now - parsed.at > SERVER_MODE_FRESH_MS) return null;
    return parsed.mode;
  } catch {
    return null;
  }
}
