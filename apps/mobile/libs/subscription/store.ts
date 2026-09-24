// Snapshots of what the server last said about 訂閱 and the AI quota, so the
// first frame has something real to draw (rule 10). They are the server's
// answers, stored — never computed here — and each is tagged with the account
// it was for, so a second account on this phone never sees the first one's.
//
// In `cache`, not `prefs`: every one of these is refetched on the next visit,
// and 清掉快取 losing them costs one request.

import { AiQuotaSchema, SubscriptionStateSchema, type AiQuota, type SubscriptionState } from '@repo/core';
import { useMemo } from 'react';
import { useMMKVString } from 'react-native-mmkv';
import * as v from 'valibot';
import { cache, readJson, writeJson } from '../storage';
import { CACHE_KEYS } from '../storage/keys';

const StoredSubscriptionSchema = v.object({
  userId: v.string(),
  /** `null` ⇒ the instance 404'd: it sells nothing. */
  state: v.nullable(SubscriptionStateSchema),
});

const StoredQuotaSchema = v.object({
  userId: v.string(),
  /** `null` ⇒ the instance has no AI softening. */
  quota: v.nullable(AiQuotaSchema),
});

/** What the last answer said, for this account. */
export type KnownSubscription =
  | { kind: 'unknown' }
  | { kind: 'absent' }
  | { kind: 'known'; state: SubscriptionState };

function parseSubscription(raw: string | undefined, userId: string | null): KnownSubscription {
  if (!raw || !userId) return { kind: 'unknown' };
  try {
    const parsed = v.safeParse(StoredSubscriptionSchema, JSON.parse(raw));
    if (!parsed.success || parsed.output.userId !== userId) return { kind: 'unknown' };
    return parsed.output.state === null
      ? { kind: 'absent' }
      : { kind: 'known', state: parsed.output.state };
  } catch {
    return { kind: 'unknown' };
  }
}

export function readSubscriptionSync(userId: string | null): KnownSubscription {
  return parseSubscription(cache.getString(CACHE_KEYS.subscription), userId);
}

/** Reactive — the Settings row follows whatever the subscription screen last learned. */
export function useKnownSubscription(userId: string | null): KnownSubscription {
  const [raw] = useMMKVString(CACHE_KEYS.subscription, cache);
  return useMemo(() => parseSubscription(raw, userId), [raw, userId]);
}

export function rememberSubscription(userId: string, state: SubscriptionState | null): void {
  writeJson(cache, CACHE_KEYS.subscription, { userId, state });
  // The subscription answer carries the quota too — one store, not two views.
  if (state) rememberAiQuota(userId, state.aiQuota);
}

export function readAiQuotaSync(userId: string | null): AiQuota | null {
  if (!userId) return null;
  const stored = readJson(cache, CACHE_KEYS.aiQuota, StoredQuotaSchema);
  return stored && stored.userId === userId ? stored.quota : null;
}

export function rememberAiQuota(userId: string, quota: AiQuota | null): void {
  writeJson(cache, CACHE_KEYS.aiQuota, { userId, quota });
}
