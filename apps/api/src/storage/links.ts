// Accounts on other servers that a xrend account can publish as.
//
//   links/<userId>/<host>.json   the access token, plus who it belongs to
//   oauth/apps/<host>.json       xrend's OAuth client on that server
//   oauth/state/<state>.json     one in-flight authorization, one-time use
//
// The tokens here are the only third-party credentials xrend holds, and they
// are write-only by scope (`write:statuses`). Two consequences worth stating:
// they never appear in a response — `LinkedAccountSchema` has no field that
// could carry one — and unlinking deletes rather than deactivates, because a
// stored token nobody can see is worse than no feature.

import type { LinkedAccount } from '@repo/core';
import type { RegisteredApp } from '../links/mastodon';

const LINKS_PREFIX = 'links/';
const APPS_PREFIX = 'oauth/apps/';
const STATE_PREFIX = 'oauth/state/';

/**
 * How long an authorization may sit half-finished.
 *
 * Same shape and the same reasoning as the passkey challenges: short, single
 * use, and consumed even when expired so the key cannot be probed repeatedly.
 */
const STATE_TTL_MS = 10 * 60 * 1000;

export interface StoredLink {
  host: string;
  handle: string;
  name: string | null;
  accessToken: string;
  linkedAt: number;
}

interface StoredState {
  userId: string;
  host: string;
  expiresAt: number;
}

function linkKey(userId: string, host: string): string {
  return `${LINKS_PREFIX}${userId}/${host}.json`;
}

function linkPrefix(userId: string): string {
  return `${LINKS_PREFIX}${userId}/`;
}

function appKey(host: string): string {
  return `${APPS_PREFIX}${host}.json`;
}

function stateKey(state: string): string {
  return `${STATE_PREFIX}${state}.json`;
}

/** Never leaves the Worker with the token attached. */
export function toWireLink(link: StoredLink): LinkedAccount {
  return { host: link.host, handle: link.handle, name: link.name, linkedAt: link.linkedAt };
}

export async function getLink(
  bucket: R2Bucket,
  userId: string,
  host: string
): Promise<StoredLink | null> {
  const object = await bucket.get(linkKey(userId, host));
  return object ? ((await object.json()) as StoredLink) : null;
}

export async function putLink(bucket: R2Bucket, userId: string, link: StoredLink): Promise<void> {
  await bucket.put(linkKey(userId, link.host), JSON.stringify(link), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function deleteLink(bucket: R2Bucket, userId: string, host: string): Promise<void> {
  await bucket.delete(linkKey(userId, host));
}

export async function listLinks(bucket: R2Bucket, userId: string): Promise<StoredLink[]> {
  const listed = await bucket.list({ prefix: linkPrefix(userId), limit: 50 });
  const loaded = await Promise.all(
    listed.objects.map(async (object) => {
      const body = await bucket.get(object.key);
      return body ? ((await body.json()) as StoredLink) : null;
    })
  );
  return loaded.filter((link): link is StoredLink => link !== null);
}

/** Drop every link one account holds. For account deletion. */
export async function forgetLinks(
  bucket: R2Bucket,
  userId: string
): Promise<{ count: number; truncated: boolean }> {
  const listed = await bucket.list({ prefix: linkPrefix(userId), limit: 1000 });
  for (const object of listed.objects) await bucket.delete(object.key);
  return { count: listed.objects.length, truncated: listed.truncated };
}

export async function getApp(bucket: R2Bucket, host: string): Promise<RegisteredApp | null> {
  const object = await bucket.get(appKey(host));
  return object ? ((await object.json()) as RegisteredApp) : null;
}

export async function putApp(bucket: R2Bucket, host: string, app: RegisteredApp): Promise<void> {
  await bucket.put(appKey(host), JSON.stringify(app), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function createState(
  bucket: R2Bucket,
  userId: string,
  host: string,
  now: number
): Promise<string> {
  const state = crypto.randomUUID().replace(/-/g, '');
  const record: StoredState = { userId, host, expiresAt: now + STATE_TTL_MS };
  await bucket.put(stateKey(state), JSON.stringify(record), {
    httpMetadata: { contentType: 'application/json' },
  });
  return state;
}

/**
 * Read a state and burn it, whatever the outcome.
 *
 * Deleted even when expired, so a caller cannot keep testing the same key —
 * and single use is what makes the state actually bind the callback to the
 * request that started it rather than just decorating the URL.
 */
export async function consumeState(
  bucket: R2Bucket,
  state: string,
  now: number
): Promise<{ userId: string; host: string } | null> {
  const object = await bucket.get(stateKey(state));
  if (!object) return null;

  const record = (await object.json()) as StoredState;
  await bucket.delete(stateKey(state));

  if (!record.expiresAt || record.expiresAt < now) return null;
  return { userId: record.userId, host: record.host };
}
