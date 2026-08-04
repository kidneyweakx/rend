// Pushing activities out to the servers that follow us.
//
// Delivery is fire-and-forget from the caller's point of view (it runs inside
// `ctx.waitUntil`), because a slow Mastodon instance must never make posting
// feel slow. Failures are logged, not retried: a proper outbox queue is the
// right fix and a silent retry loop inside a request is not.

import { ensureKeyPair, keyIdFor } from './keys';
import { signRequest } from './signature';
import { listFollowers, type StoredFollower } from '../storage/fediverse';
import type { Store } from '../storage/store';
import type { FediverseConfig } from './config';

/** Prefer a shared inbox so one POST serves every follower on that server. */
function inboxesFor(followers: readonly StoredFollower[]): string[] {
  const inboxes = new Set<string>();
  for (const follower of followers) {
    const target = follower.sharedInbox ?? follower.inbox;
    if (target) inboxes.add(target);
  }
  return [...inboxes];
}

export async function deliverToInbox(
  inbox: string,
  activity: unknown,
  keyId: string,
  privateKeyPem: string
): Promise<boolean> {
  const signed = await signRequest(inbox, JSON.stringify(activity), keyId, privateKeyPem);

  const response = await fetch(signed.url, {
    method: 'POST',
    headers: signed.headers,
    body: signed.body,
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    console.error(`fediverse delivery to ${inbox} failed: HTTP ${response.status}`);
  }
  return response.ok;
}

/** Deliver one activity to every follower of `userId`. */
export async function deliverToFollowers(
  store: Store,
  config: FediverseConfig,
  userId: string,
  activity: unknown
): Promise<void> {
  const followers = await listFollowers(store, userId);
  const inboxes = inboxesFor(followers);
  if (inboxes.length === 0) return;

  const { privateKeyPem } = await ensureKeyPair(store.bucket, userId);
  const keyId = keyIdFor(config.origin, userId);

  await Promise.all(
    inboxes.map(async (inbox) => {
      try {
        await deliverToInbox(inbox, activity, keyId, privateKeyPem);
      } catch (error) {
        console.error(`fediverse delivery to ${inbox} threw: ${String(error)}`);
      }
    })
  );
}
