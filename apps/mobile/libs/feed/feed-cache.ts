// The first page of the feed, mirrored into MMKV.
//
// This is what makes rule 10 work on the feed: `useFeed` seeds its state from
// `readFeedSync()` inside `useState(() => …)`, so relaunching the app paints
// yesterday's posts on frame 1 and revalidates behind them. A skeleton on a warm
// start is a bug, not a loading state.

import { FeedResponseSchema, type FeedResponse } from '@repo/core';
import { cache, readJson, writeJson } from '../storage';
import { CACHE_KEYS } from '../storage/keys';

/** Older than this and we show the cached page but do not pretend it is current. */
export const FEED_STALE_MS = 5 * 60 * 1000;

export interface CachedFeed {
  response: FeedResponse;
  ageMs: number;
  isStale: boolean;
}

export function readFeedSync(now: number = Date.now()): CachedFeed | null {
  const response = readJson(cache, CACHE_KEYS.feed, FeedResponseSchema);
  if (!response) return null;

  const ageMs = Math.max(0, now - response.generatedAt);
  return { response, ageMs, isStale: ageMs > FEED_STALE_MS };
}

export function writeFeedSync(response: FeedResponse): void {
  // Only the first page is cached — later pages are cheap to refetch and would
  // otherwise grow this blob without bound.
  writeJson(cache, CACHE_KEYS.feed, response);
}

export function clearFeedCache(): void {
  cache.remove(CACHE_KEYS.feed);
}
