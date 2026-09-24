// Reading public posts through the Mastodon client API.
//
// Two endpoints, both anonymous:
//
//   tag      `/api/v1/timelines/tag/<tag>` — the cheap path for a room: one
//            request returns twenty posts from twenty authors.
//   account  `/api/v1/accounts/lookup` + `/api/v1/accounts/<id>/statuses` — the
//            way to read a *person* on a Mastodon instance that runs in
//            "authorized fetch" mode, where the ActivityPub outbox answers 401 to
//            anything unsigned. Same person, same public posts, different door.
//
// This is Mastodon's client API, not ActivityPub, so it exists only on Mastodon
// and its API-compatible forks, and an instance that turned `timeline_preview`
// off answers 422 to anyone without a user token (g0v.social does).
//
// A tag source is a room and an actor source is a person; neither reader is a
// fallback for the *other kind*. Substituting a room for a person would give
// someone posts they did not ask for. The account endpoint standing in for an
// outbox is not that — it is the same person's posts, read another way.

import type { SourceProblem } from '../schemas';
import { imagesFromMastodon, type MastodonAttachment } from './attachments';
import { htmlToText } from './html';
import { fetchText, type FediverseReadOptions } from './http';
import type { RemoteNote } from './ingest';
import { problemForStatus, windowOf, type CoveredWindow } from './window';

/** Per source, per run. Small on purpose — this is a trickle, not a scrape. */
export const POSTS_PER_SOURCE = 20;

const MAX_BODY_BYTES = 2 * 1024 * 1024;

interface MastodonAccount {
  id?: string;
  acct?: string;
  username?: string;
  display_name?: string;
}

interface MastodonStatus {
  uri?: string;
  url?: string | null;
  content?: string;
  created_at?: string;
  sensitive?: boolean;
  spoiler_text?: string;
  visibility?: string;
  in_reply_to_id?: string | null;
  in_reply_to_account_id?: string | null;
  reblog?: unknown;
  account?: MastodonAccount;
  tags?: { name?: string }[];
  media_attachments?: MastodonAttachment[];
}

export type MastodonRead =
  | {
      ok: true;
      notes: RemoteNote[];
      sampled: number;
      skipped: Record<string, number>;
      window: CoveredWindow | null;
    }
  | { ok: false; problem: SourceProblem };

/** A display name is the author's own words about themselves: kept, but bounded. */
export function cleanDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  const chars = [...trimmed];
  return chars.length > 64 ? `${chars.slice(0, 63).join('')}…` : trimmed;
}

function noteFrom(status: MastodonStatus, host: string): RemoteNote | null {
  const objectId = status.uri;
  const url = status.url ?? status.uri;
  const acct = status.account?.acct;
  if (!objectId || !url || !acct) return null;

  const text = htmlToText(status.content ?? '');
  if (!text.trim()) return null;

  return {
    objectId,
    url,
    // `acct` is bare for an account local to the instance we asked, and
    // `user@host` for one that instance itself federated in.
    handle: acct.includes('@') ? `@${acct}` : `@${acct}@${host}`,
    host: acct.includes('@') ? (acct.split('@')[1] ?? host) : host,
    displayName: cleanDisplayName(status.account?.display_name),
    text,
    topics: (status.tags ?? []).flatMap((tag) => (tag.name ? [tag.name] : [])),
    images: imagesFromMastodon(status.media_attachments),
    createdAt: status.created_at ? Date.parse(status.created_at) : Date.now(),
  };
}

/**
 * Why a status is not something xrend will carry. Counted, not silent.
 *
 * `selfThread` — on an account read, a reply to the author's *own* post is the
 * next part of their thread and is as much theirs as the first; on a tag read
 * there is no single author, so every reply is half of somebody's conversation.
 */
function rejection(status: MastodonStatus, selfAccountId: string | null): string | null {
  if (status.reblog) return 'boost';
  if (status.visibility && status.visibility !== 'public') return 'not_public';
  if (status.in_reply_to_id) {
    const selfThread =
      selfAccountId !== null && status.in_reply_to_account_id === selfAccountId;
    if (!selfThread) return 'reply';
  }
  // A content warning is a request. Importing the post without the warning
  // would be ignoring it, and xrend has nowhere to put one.
  if (status.sensitive || status.spoiler_text) return 'sensitive';
  return null;
}

async function getJson(url: string, options: FediverseReadOptions): Promise<unknown | number> {
  const fetched = await fetchText(url, { accept: 'application/json' }, { maxBytes: MAX_BODY_BYTES, ...options });
  if (!fetched.ok) return fetched.status;
  try {
    return JSON.parse(fetched.text) as unknown;
  } catch {
    // An HTML error page with a 200 is not the Mastodon API, whatever else it is.
    return 415;
  }
}

/**
 * 422 is the specific, common one: Mastodon's "This method requires an
 * authenticated user" when an instance has timeline preview turned off. Calling
 * it unreachable would send someone off to check a hostname that is fine. 404
 * here means no Mastodon API at all (Misskey, Matters) — `unsupported`, not
 * `not_found`, because the *source* may well exist; this door does not.
 */
function apiProblem(status: number): SourceProblem {
  if (status === 404 || status === 410) return 'unsupported';
  return problemForStatus(status);
}

function readStatuses(
  statuses: unknown,
  host: string,
  selfAccountId: string | null
): MastodonRead {
  if (!Array.isArray(statuses)) return { ok: false, problem: 'unsupported' };

  const notes: RemoteNote[] = [];
  const skipped: Record<string, number> = {};
  const count = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };

  for (const entry of statuses as MastodonStatus[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const rejected = rejection(entry, selfAccountId);
    if (rejected) {
      count(rejected);
      continue;
    }
    const note = noteFrom(entry, host);
    if (!note) {
      count('empty');
      continue;
    }
    notes.push(note);
  }

  const window = windowOf(
    (statuses as MastodonStatus[]).map((entry) =>
      typeof entry?.created_at === 'string' ? Date.parse(entry.created_at) : Number.NaN
    )
  );
  return { ok: true, notes, sampled: statuses.length, skipped, window };
}

export async function readTagTimeline(
  host: string,
  tag: string,
  options: FediverseReadOptions = {}
): Promise<MastodonRead> {
  const statuses = await getJson(
    `https://${host}/api/v1/timelines/tag/${encodeURIComponent(tag)}` +
      `?limit=${POSTS_PER_SOURCE}&local=false`,
    options
  );
  if (typeof statuses === 'number') return { ok: false, problem: apiProblem(statuses) };
  return readStatuses(statuses, host, null);
}

/**
 * One person's recent public posts, through the client API.
 *
 * Replies and boosts are excluded by the server where it can (`exclude_*`) and
 * again by {@link rejection}, because a fork that ignores the query parameter
 * must not get its boosts imported on a technicality.
 */
export async function readAccountStatuses(
  host: string,
  user: string,
  options: FediverseReadOptions = {}
): Promise<MastodonRead> {
  const account = await getJson(
    `https://${host}/api/v1/accounts/lookup?acct=${encodeURIComponent(user)}`,
    options
  );
  if (typeof account === 'number') return { ok: false, problem: apiProblem(account) };

  const id = (account as MastodonAccount | null)?.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return { ok: false, problem: 'unsupported' };
  }

  const statuses = await getJson(
    `https://${host}/api/v1/accounts/${id}/statuses` +
      `?limit=${POSTS_PER_SOURCE}&exclude_reblogs=true`,
    options
  );
  if (typeof statuses === 'number') return { ok: false, problem: apiProblem(statuses) };
  return readStatuses(statuses, host, id);
}
