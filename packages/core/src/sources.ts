// 聯邦來源 — somewhere xrend reads public posts from.
//
// The fediverse does not offer one way in, so there are two shapes:
//
//   tag    a Mastodon hashtag timeline (`/api/v1/timelines/tag/<tag>`). One
//          request, many authors, no identity needed. Not universal: Misskey
//          does not serve that path at all, and a Mastodon instance that turned
//          `timeline_preview` off answers 422 to anyone who is not logged in —
//          g0v.social, the largest Taiwanese instance, does exactly this.
//   actor  one account's ActivityPub outbox. Works on anything that speaks
//          ActivityPub, which is the whole fediverse. It is the only way into
//          matters.town (an AP gateway with no Mastodon API at all) and the way
//          around g0v.social's closed API — its outboxes are public even though
//          its timeline endpoints are not.
//
// A source is identified by a single string so it can be a D1 primary key, a
// route parameter, and a stable subscription id without three encodings that
// can disagree. Everything here is pure: the app validates what someone typed
// as they type it and the API re-validates on submit with identical results.

import { checkTopic, normalizeTopic } from './topics';

export const SOURCE_KINDS = ['tag', 'actor'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * Tags worth trying on a Chinese-language instance.
 *
 * Same status as `SUGGESTED_TOPICS`: a starting point, not a ranking. Picking a
 * server out of a directory of thousands and then being handed an empty text
 * box is not a step anybody can take — you have to already know what people
 * over there tag things. These are the ones that were checked for volume on
 * Taiwanese instances and that clear the cooler's zero-tolerance bar for a tag.
 *
 * Deliberately food, cats and daily life. `#台灣` has plenty of volume and is
 * almost entirely party politics — offering it here would be suggesting the
 * exact feed xrend exists to not be.
 */
export const SUGGESTED_SOURCE_TAGS = [
  '貓',
  '美食',
  '甜點',
  '料理',
  '日常',
  '植物',
  '咖啡',
  '宵夜',
] as const;

export interface TagSource {
  kind: 'tag';
  /** Bare hostname, lowercased. `klog.tw`. */
  host: string;
  /** Without the leading `#`. */
  tag: string;
}

export interface ActorSource {
  kind: 'actor';
  host: string;
  /** The `preferredUsername`, without `@`. */
  user: string;
}

export type SourceRef = TagSource | ActorSource;

/**
 * Hostnames only — no scheme, no port, no path.
 *
 * A port would mean the id no longer round-trips through a `host:tag` key, and
 * every real fediverse instance is on 443 anyway. Rejecting it is better than
 * silently dropping it and polling the wrong server.
 */
const HOST_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Mastodon allows `[A-Za-z0-9_]`; Matters usernames add `.` and `-`. Kept as the
 * union rather than per-software, because the check that matters is "can this go
 * in a key and a URL path", and WebFinger will reject a name that does not exist
 * far more accurately than a regex would.
 */
const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

export type SourceRejection =
  | 'empty'
  | 'bad_host'
  | 'bad_user'
  | 'bad_tag'
  /** The tag would name a fight. Same zero-tolerance bar as a xrend 話題. */
  | 'too_hot';

export type SourceCheck = { ok: true; source: SourceRef } | { ok: false; reason: SourceRejection };

/** Strip scheme, port, path, trailing dots and case. Does not validate. */
export function normalizeHost(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^@+/, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.+$/, '');
}

export function isHost(value: string): boolean {
  return value.length <= 253 && HOST_RE.test(value);
}

/**
 * Read `@user@host` in any of the forms someone might paste: the acct URI, a
 * profile URL, a Mastodon `@user@host`, or an ActivityPub actor id.
 *
 * Returns `null` rather than guessing when there is no host — a bare `@someone`
 * is not addressable, and defaulting it to some instance would be inventing the
 * part that decides which server gets polled.
 */
export function parseAcct(input: string): { user: string; host: string } | null {
  const raw = input.trim();
  if (!raw) return null;

  // `https://host/@user`, `https://host/users/user`, `https://host/ap/users/user`
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? safeUrl(raw) : null;
  if (url) {
    const segments = url.pathname.split('/').filter(Boolean);
    // A status URL (`/@user/1234`, `/users/user/statuses/1234`) names its
    // author before the post id, so the last segment is the wrong one to read.
    const mention = segments.find((segment) => segment.startsWith('@'));
    const usersAt = segments.indexOf('users');
    const name =
      mention ??
      (usersAt >= 0 ? segments[usersAt + 1] : undefined) ??
      segments.at(-1);
    if (!name) return null;
    return finishAcct(name.replace(/^@/, ''), url.hostname);
  }

  const acct = raw.replace(/^acct:/i, '').replace(/^@/, '');
  const at = acct.lastIndexOf('@');
  if (at <= 0) return null;
  return finishAcct(acct.slice(0, at), acct.slice(at + 1));
}

function finishAcct(user: string, host: string): { user: string; host: string } | null {
  const normalizedHost = normalizeHost(host);
  if (!isHost(normalizedHost) || !USER_RE.test(user)) return null;
  return { user, host: normalizedHost };
}

function safeUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Validate a hashtag source.
 *
 * The tag runs through {@link checkTopic}, which is zero tolerance — any heat
 * signal at all and it is refused. That is deliberately the same bar a xrend
 * 話題 has to clear, for the same reason: a subscribed tag is a standing
 * instruction to pipe a whole remote conversation in here, and there is no
 * softened version of a room's name. The posts inside it would still each go
 * through the cooler, but `#戰爭` is not a feed xrend agrees to carry at all.
 */
export function checkTagSource(hostInput: string, tagInput: string): SourceCheck {
  const host = normalizeHost(hostInput);
  if (!host) return { ok: false, reason: 'empty' };
  if (!isHost(host)) return { ok: false, reason: 'bad_host' };

  const tag = normalizeTopic(tagInput);
  if (!tag) return { ok: false, reason: 'empty' };

  const checked = checkTopic(tag);
  if (!checked.ok) {
    return { ok: false, reason: checked.reason === 'too_hot' ? 'too_hot' : 'bad_tag' };
  }

  return { ok: true, source: { kind: 'tag', host, tag: checked.topic } };
}

export function checkActorSource(input: string, hostInput?: string): SourceCheck {
  // Either a full `@user@host`, or a bare username plus a host picked elsewhere
  // in the UI — the instance browser knows the host, the text field knows the
  // name, and neither should have to build the other's string.
  const combined = hostInput && !input.includes('@') ? `${input}@${normalizeHost(hostInput)}` : input;
  const parsed = parseAcct(combined);
  if (!parsed) {
    const host = normalizeHost(hostInput ?? '');
    if (hostInput && !isHost(host)) return { ok: false, reason: 'bad_host' };
    return { ok: false, reason: 'bad_user' };
  }
  return { ok: true, source: { kind: 'actor', host: parsed.host, user: parsed.user } };
}

/**
 * `tag:klog.tw:%E8%B2%93` / `actor:matters.town:hi176`
 *
 * Percent-encoding the tag is what makes the two-colon split unambiguous:
 * `encodeURIComponent` escapes `:` and `/`, and a hostname and a username can
 * contain neither, so the first two colons are always the separators.
 */
export function sourceId(ref: SourceRef): string {
  return ref.kind === 'tag'
    ? `tag:${ref.host}:${encodeURIComponent(ref.tag)}`
    : `actor:${ref.host}:${ref.user}`;
}

export function parseSourceId(id: string): SourceRef | null {
  const firstColon = id.indexOf(':');
  if (firstColon < 0) return null;
  const kind = id.slice(0, firstColon);
  const rest = id.slice(firstColon + 1);
  const secondColon = rest.indexOf(':');
  if (secondColon <= 0) return null;

  const host = rest.slice(0, secondColon);
  const value = rest.slice(secondColon + 1);
  if (!isHost(host) || !value) return null;

  if (kind === 'tag') {
    let tag: string;
    try {
      tag = decodeURIComponent(value);
    } catch {
      return null;
    }
    // Re-validated rather than trusted: an id can arrive from a route parameter,
    // and a tag that would be refused on subscribe must not become readable by
    // being spelled as an id.
    const checked = checkTagSource(host, tag);
    return checked.ok ? checked.source : null;
  }

  if (kind === 'actor') {
    return USER_RE.test(value) ? { kind: 'actor', host, user: value } : null;
  }

  return null;
}

/** `#貓 · klog.tw` / `@hi176@matters.town` — what the card shows. */
export function formatSource(ref: SourceRef): string {
  return ref.kind === 'tag' ? `#${ref.tag} · ${ref.host}` : `@${ref.user}@${ref.host}`;
}

/**
 * How a source's posts are attributed.
 *
 * A tag source has no single author, so this is only the source's own label; the
 * per-post handle always comes from the note itself. Kept next to
 * {@link formatSource} so the two cannot drift.
 */
export function sourceHandle(ref: SourceRef): string | null {
  return ref.kind === 'actor' ? `@${ref.user}@${ref.host}` : null;
}

export type ResolvedSourceInput =
  | { kind: 'source'; source: SourceRef }
  | { kind: 'branch'; host: string };

/**
 * What someone pasted into search, when it names a source or a server
 * (spec §10.2 step 5): `#tag@host`, a tag URL, `@user@host`, a profile URL,
 * or a bare hostname.
 *
 * `null` for everything else — ordinary words stay ordinary search. A tag goes
 * through the same zero-tolerance check the add screen uses, so a pasted
 * `#吵架@host` never turns into an offer to subscribe to it.
 */
export function resolveSourceInput(input: string): ResolvedSourceInput | null {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;

  const tagAt = /^#([^@#]+)@(.+)$/.exec(raw);
  if (tagAt) {
    const checked = checkTagSource(tagAt[2] ?? '', tagAt[1] ?? '');
    return checked.ok ? { kind: 'source', source: checked.source } : null;
  }

  const isUrl = /^https?:\/\//i.test(raw);
  if (isUrl) {
    const url = safeUrl(raw);
    const segments = url?.pathname.split('/').filter(Boolean) ?? [];
    if (url && segments[0] === 'tags' && segments[1]) {
      let name = segments[1];
      try {
        name = decodeURIComponent(name);
      } catch {
        return null;
      }
      const checked = checkTagSource(url.hostname, name);
      return checked.ok ? { kind: 'source', source: checked.source } : null;
    }
  }

  if (raw.includes('@') || isUrl) {
    const acct = parseAcct(raw);
    if (acct) {
      const checked = checkActorSource(`@${acct.user}@${acct.host}`);
      if (checked.ok) return { kind: 'source', source: checked.source };
    }
    if (!isUrl) return null;
  }

  const host = normalizeHost(raw);
  return host.includes('.') && isHost(host) ? { kind: 'branch', host } : null;
}
