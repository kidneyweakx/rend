// Where federation is switched on, and the one place that knows this instance's
// public identity.
//
// The two directions are gated separately, because they need different things:
//
//   out  `FEDIVERSE_DOMAIN` — serving an actor, being followed, delivering
//        posts. Without it every ActivityPub route 404s, because an actor
//        document served under the wrong hostname is not a degraded feature, it
//        is a broken identity other servers will fetch and cache.
//   in   `FEDIVERSE_TAG_SOURCES` — pulling public posts into the feed. This
//        needs no identity of our own, so it works with no domain configured.
//
// So a fresh instance on a workers.dev URL can fill its feed from the fediverse
// long before it has a domain to federate out from.

import type { PostCategory } from '@repo/core';
import { isPostCategory } from '@repo/core';
import type { Env } from '../env';

export interface FediverseConfig {
  domain: string;
  /** `https://<domain>` — the origin every id in an actor or note is built from. */
  origin: string;
}

export function fediverseConfig(env: Env): FediverseConfig | null {
  const domain = env.FEDIVERSE_DOMAIN?.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!domain) return null;
  return { domain, origin: `https://${domain}` };
}

/**
 * The ASCII username this account federates under.
 *
 * xrend handles are Chinese (`軟爛的水豚#3a1f`) and `#` is not legal in a
 * WebFinger acct: URI, so the wire name is derived from the user id instead and
 * the Chinese handle rides along as the actor's display `name`.
 */
export function preferredUsername(userId: string): string {
  return `u${userId.replace(/^u_/, '').replace(/-/g, '').slice(0, 12)}`;
}

export function actorId(config: FediverseConfig, userId: string): string {
  return `${config.origin}/ap/users/${preferredUsername(userId)}`;
}

/** `@u8d9b9551@xrend.example` — what you type into Mastodon or Threads to follow. */
export function fediverseHandle(config: FediverseConfig, userId: string): string {
  return `@${preferredUsername(userId)}@${config.domain}`;
}

export function noteId(config: FediverseConfig, postId: string): string {
  return `${config.origin}/ap/posts/${postId}`;
}

export interface TagSource {
  host: string;
  tag: string;
  category: PostCategory;
}

/**
 * Parse `FEDIVERSE_TAG_SOURCES`. A malformed entry is dropped rather than
 * defaulted — guessing a category for somebody else's post is exactly the kind
 * of invention rule 8 forbids.
 */
export function tagSources(env: Env): TagSource[] {
  const raw = env.FEDIVERSE_TAG_SOURCES?.trim();
  if (!raw) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error('FEDIVERSE_TAG_SOURCES is not valid JSON — ingest disabled.');
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const sources: TagSource[] = [];
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { host, tag, category } = entry as Record<string, unknown>;
    if (typeof host !== 'string' || !host.trim()) continue;
    if (typeof tag !== 'string' || !tag.trim()) continue;
    if (!isPostCategory(category)) {
      console.error(`FEDIVERSE_TAG_SOURCES: "${String(category)}" is not a xrend category.`);
      continue;
    }
    sources.push({
      host: host.trim().replace(/^https?:\/\//, '').replace(/\/+$/, ''),
      tag: tag.trim().replace(/^#/, ''),
      category,
    });
  }
  return sources;
}

export const ACTIVITY_JSON = 'application/activity+json';
export const AS_CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  'https://w3id.org/security/v1',
];
