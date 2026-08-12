// Reading a hashtag timeline through the Mastodon public API.
//
// This is the cheap path: one request returns twenty posts from twenty authors,
// no identity needed. It is also the narrow one — the endpoint is Mastodon's
// client API, not ActivityPub, so it exists only on Mastodon and its API-
// compatible forks, and an instance that turned `timeline_preview` off answers
// 422 to anyone without a user token.
//
// When it is unavailable, `outbox.ts` is the way in. Neither is a fallback for
// the other: a tag source is a room, an actor source is a person, and silently
// substituting one for the other would give someone posts they did not ask for.

import type { SourceProblem } from '@repo/core';
import { imagesFromMastodon, type MastodonAttachment } from './attachments';
import { htmlToText } from './html';
import type { RemoteNote } from './ingest';

const FETCH_TIMEOUT_MS = 8000;
const USER_AGENT = 'xrend/0.1 (+fediverse ingest)';

/** Per source, per run. Small on purpose — this is a trickle, not a scrape. */
export const POSTS_PER_SOURCE = 20;

interface MastodonAccount {
  acct?: string;
}

interface MastodonStatus {
  uri?: string;
  url?: string;
  content?: string;
  created_at?: string;
  sensitive?: boolean;
  spoiler_text?: string;
  visibility?: string;
  in_reply_to_id?: string | null;
  reblog?: unknown;
  account?: MastodonAccount;
  tags?: { name?: string }[];
  media_attachments?: MastodonAttachment[];
}

export type TagRead =
  | { ok: true; notes: RemoteNote[]; sampled: number; skipped: Record<string, number> }
  | { ok: false; problem: SourceProblem };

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
    text,
    topics: (status.tags ?? []).flatMap((tag) => (tag.name ? [tag.name] : [])),
    images: imagesFromMastodon(status.media_attachments),
    createdAt: status.created_at ? Date.parse(status.created_at) : Date.now(),
  };
}

/** Why a status is not something xrend will carry. Counted, not silent. */
function rejection(status: MastodonStatus): string | null {
  if (status.reblog) return 'boost';
  if (status.visibility && status.visibility !== 'public') return 'not_public';
  // Half a conversation. See the same rule in outbox.ts.
  if (status.in_reply_to_id) return 'reply';
  // A content warning is a request. Importing the post without the warning
  // would be ignoring it, and xrend has nowhere to put one.
  if (status.sensitive || status.spoiler_text) return 'sensitive';
  return null;
}

export async function readTagTimeline(host: string, tag: string): Promise<TagRead> {
  const endpoint =
    `https://${host}/api/v1/timelines/tag/${encodeURIComponent(tag)}` +
    `?limit=${POSTS_PER_SOURCE}&local=false`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, problem: 'unreachable' };
  }

  if (!response.ok) {
    // 422 is the specific, common one: Mastodon's "This method requires an
    // authenticated user" when an instance has timeline preview turned off.
    // g0v.social — the largest Taiwanese instance — answers exactly this, and
    // calling it unreachable would send someone off to check a hostname that is
    // perfectly fine. 404 means no Mastodon API here at all (Misskey, Matters).
    if (response.status === 401 || response.status === 403 || response.status === 422) {
      return { ok: false, problem: 'auth_required' };
    }
    if (response.status === 404 || response.status === 410) {
      return { ok: false, problem: 'unsupported' };
    }
    return { ok: false, problem: 'unreachable' };
  }

  let statuses: unknown;
  try {
    statuses = await response.json();
  } catch {
    return { ok: false, problem: 'unsupported' };
  }
  if (!Array.isArray(statuses)) return { ok: false, problem: 'unsupported' };

  const notes: RemoteNote[] = [];
  const skipped: Record<string, number> = {};
  const count = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };

  for (const entry of statuses as MastodonStatus[]) {
    const rejected = rejection(entry);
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

  return { ok: true, notes, sampled: statuses.length, skipped };
}
