// 分店名冊 — the people a branch itself says want to be found.
//
// Mastodon's `/api/v1/directory` lists only accounts that ticked "suggest my
// account to others" (`discoverable`). That opt-in is the whole reason this
// file exists instead of a hard-coded list of interesting strangers: xrend
// never picks a private person out of a crowd and puts them on a menu. The
// branch's own directory already answers "who asked to be discovered here".
//
// Read by the phone, straight from the branch. The server does not proxy it —
// it has nothing to add, and it would learn which branch you were browsing.
//
// What is kept, and why:
//
// - **The branch's order**, `order=active`. Their list, their order; we do not
//   re-rank somebody else's community.
// - **No bots.** They are overwhelmingly news relays, and xrend has no news.
// - **The bio only when it is calm.** A self-description is not a post, so it
//   is not softened — softening someone's description of themselves would be
//   putting words in their mouth. But the menu is our page, so a bio that reads
//   as a fight is left off entirely rather than shown uncooled. The person is
//   still listed; their own words just are not repeated here.
// - **No counts.** Follower and post counts are exactly the engagement numbers
//   xrend refuses to sort by, and showing them on a picker is sorting by them
//   with extra steps.

import { analyzeHeat } from '../heat';
import { checkActorSource, type ActorSource } from '../sources';
import { htmlToText } from './html';
import { fetchText, type FediverseReadOptions } from './http';
import { cleanDisplayName } from './mastodon';

export interface DirectoryPerson {
  source: ActorSource;
  /** `@user@host`. */
  handle: string;
  displayName: string | null;
  /** Plain text, bounded, and only when calm. `null` otherwise. */
  bio: string | null;
  /** Hotlinked from the branch, same trade as post images (spec §21.4). */
  avatar: string | null;
  /** When the branch last saw them post; `null` if it did not say. */
  lastPostedAt: number | null;
}

export type BranchDirectoryRead =
  | { ok: true; people: DirectoryPerson[] }
  | { ok: false; problem: 'unreachable' | 'unsupported' };

const DIRECTORY_PAGE = 40;
const BIO_MAX = 120;

interface MastodonDirectoryAccount {
  acct?: unknown;
  username?: unknown;
  display_name?: unknown;
  note?: unknown;
  avatar_static?: unknown;
  avatar?: unknown;
  bot?: unknown;
  last_status_at?: unknown;
  discoverable?: unknown;
}

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function calmBio(note: unknown): string | null {
  if (typeof note !== 'string') return null;
  const text = htmlToText(note).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (analyzeHeat(text).level !== 'calm') return null;
  const chars = [...text];
  return chars.length > BIO_MAX ? `${chars.slice(0, BIO_MAX - 1).join('')}…` : text;
}

/** One page of a branch's opt-in directory, local accounts only. */
export async function readBranchDirectory(
  host: string,
  { offset = 0, ...options }: FediverseReadOptions & { offset?: number } = {}
): Promise<BranchDirectoryRead> {
  const query = new URLSearchParams({
    local: 'true',
    order: 'active',
    limit: String(DIRECTORY_PAGE),
    offset: String(Math.max(0, Math.trunc(offset))),
  });
  const fetched = await fetchText(
    `https://${host}/api/v1/directory?${query.toString()}`,
    { accept: 'application/json' },
    { maxBytes: 1024 * 1024, ...options }
  );
  if (!fetched.ok) {
    // 404 is "this software has no such endpoint" (Misskey, gateways); anything
    // else is a server that exists and did not answer us this time.
    return { ok: false, problem: fetched.status === 404 ? 'unsupported' : 'unreachable' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fetched.text);
  } catch {
    return { ok: false, problem: 'unsupported' };
  }
  if (!Array.isArray(parsed)) return { ok: false, problem: 'unsupported' };

  const people: DirectoryPerson[] = [];
  for (const raw of parsed as MastodonDirectoryAccount[]) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.bot === true) continue;
    // The endpoint only lists discoverable accounts; a server that sends one
    // flagged otherwise gets believed on the flag, not the endpoint.
    if (raw.discoverable === false) continue;
    const user = typeof raw.username === 'string' ? raw.username : null;
    if (!user) continue;
    const checked = checkActorSource(user, host);
    if (!checked.ok || checked.source.kind !== 'actor') continue;
    const lastPosted = typeof raw.last_status_at === 'string' ? Date.parse(raw.last_status_at) : NaN;
    people.push({
      source: checked.source,
      handle: `@${checked.source.user}@${checked.source.host}`,
      displayName: cleanDisplayName(raw.display_name),
      bio: calmBio(raw.note),
      avatar: httpsUrl(raw.avatar_static) ?? httpsUrl(raw.avatar),
      lastPostedAt: Number.isFinite(lastPosted) ? lastPosted : null,
    });
  }
  return { ok: true, people };
}
