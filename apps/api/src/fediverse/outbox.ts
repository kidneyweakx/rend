// Reading one account's public posts straight out of its ActivityPub outbox.
//
// This exists because the Mastodon hashtag API is not the fediverse, it is one
// implementation's client API, and two of the servers xrend most wants to read
// do not serve it:
//
//   matters.town  is an ActivityPub *gateway* (`matters-gateway-core`). It has
//                 no `/api/v1/*` at all — outboxes are the only way in.
//   g0v.social    runs Mastodon with `timeline_preview` off, so every timeline
//                 endpoint answers 422 to a caller without a user token. Its
//                 outboxes are public regardless, because ActivityPub has to
//                 serve them for federation to work.
//
// So this path is both more portable and less blockable than the tag path. The
// cost is that it reads one account at a time — a subscription to a person, not
// to a room.
//
// Nothing here is signed. Everything it asks for is what any server on the
// network can fetch anonymously; a source that requires an authorized fetch is
// reported as `auth_required` rather than worked around.

import type { SourceProblem } from '@repo/core';
import { htmlToText } from './html';
import type { RemoteNote } from './ingest';

const ACCEPT =
  'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"';
const USER_AGENT = 'xrend/0.1 (+fediverse ingest)';
const FETCH_TIMEOUT_MS = 8000;
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

/**
 * Ceiling on one outbox document.
 *
 * Matters returns its whole outbox inline with no paging, so the size of the
 * response is the size of somebody's entire publishing history. 4 MB is far
 * above any real account today and far below what would hurt a Worker.
 */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** Items considered per read. The rest of the collection waits for the next run. */
const MAX_ITEMS = 40;

export type OutboxRead =
  | { ok: true; notes: RemoteNote[]; sampled: number }
  | { ok: false; problem: SourceProblem };

interface JsonLdObject {
  id?: string;
  type?: string | string[];
  name?: string;
  summary?: string | null;
  content?: string;
  url?: unknown;
  published?: string;
  attributedTo?: unknown;
  to?: unknown;
  cc?: unknown;
  sensitive?: boolean;
  tag?: unknown;
  object?: unknown;
  actor?: unknown;
  inReplyTo?: unknown;
  outbox?: string;
  preferredUsername?: string;
  orderedItems?: unknown;
  items?: unknown;
  first?: unknown;
}

async function getJson(url: string): Promise<JsonLdObject | number> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: ACCEPT, 'user-agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return 0;
  }

  if (!response.ok) return response.status;

  const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return 413;

  const text = await response.text();
  if (text.length > MAX_BODY_BYTES) return 413;

  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? (parsed as JsonLdObject) : 422;
  } catch {
    // A server that answers an activity+json request with HTML is not speaking
    // ActivityPub here, whatever it serves elsewhere.
    return 415;
  }
}

/** HTTP status → the reason we are willing to show someone. */
function problemFor(status: number): SourceProblem {
  if (status === 0) return 'unreachable';
  if (status === 401 || status === 403 || status === 422) return 'auth_required';
  if (status === 404 || status === 410) return 'not_found';
  return 'unsupported';
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

function typeOf(value: JsonLdObject): string[] {
  return asArray(value.type).filter((entry): entry is string => typeof entry === 'string');
}

function firstString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstString(entry);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object' && value !== null) {
    const href = (value as { href?: unknown }).href;
    return typeof href === 'string' ? href : null;
  }
  return null;
}

function isPublic(object: JsonLdObject): boolean {
  const audience = [...asArray(object.to), ...asArray(object.cc)];
  return audience.some((entry) => entry === PUBLIC || entry === 'as:Public' || entry === 'Public');
}

function hashtags(object: JsonLdObject): string[] {
  return asArray(object.tag).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const tag = entry as JsonLdObject;
    if (!typeOf(tag).includes('Hashtag')) return [];
    return typeof tag.name === 'string' ? [tag.name] : [];
  });
}

/**
 * Resolve `@user@host` to an actor document via WebFinger.
 *
 * WebFinger rather than guessing `https://host/users/<name>`: that pattern is
 * Mastodon's, and Matters serves actors from `/ap/users/<name>`. Guessing would
 * work on the instance we tested and quietly fail on the next one.
 */
async function resolveActor(host: string, user: string): Promise<JsonLdObject | SourceProblem> {
  const finger = await getJson(
    `https://${host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${user}@${host}`)}`
  );
  if (typeof finger === 'number') return problemFor(finger);

  const links = asArray((finger as { links?: unknown }).links);
  let actorUrl: string | null = null;
  for (const link of links) {
    if (typeof link !== 'object' || link === null) continue;
    const { rel, type, href } = link as { rel?: unknown; type?: unknown; href?: unknown };
    if (rel !== 'self') continue;
    if (typeof type === 'string' && !type.includes('activity+json') && !type.includes('ld+json')) {
      continue;
    }
    if (typeof href === 'string') {
      actorUrl = href;
      break;
    }
  }
  if (!actorUrl) return 'unsupported';

  // The actor has to live on the host we asked, or a WebFinger record could
  // point us at any server on the internet and we would poll it under this
  // source's name.
  const parsed = safeUrl(actorUrl);
  if (!parsed || parsed.hostname.toLowerCase() !== host) return 'unsupported';

  const actor = await getJson(actorUrl);
  return typeof actor === 'number' ? problemFor(actor) : actor;
}

function safeUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Fetch the items of an outbox, following the one hop to its first page.
 *
 * Two shapes in the wild: Mastodon's `OrderedCollection` whose items live on a
 * separate page, and Matters' `OrderedCollection` that carries `orderedItems`
 * inline. Both are legal.
 */
async function outboxItems(outboxUrl: string): Promise<JsonLdObject[] | SourceProblem> {
  const collection = await getJson(outboxUrl);
  if (typeof collection === 'number') return problemFor(collection);

  const inline = asArray(collection.orderedItems ?? collection.items);
  if (inline.length > 0) return objectsOf(inline);

  const firstPage = firstString(collection.first) ?? `${outboxUrl}?page=true`;
  const page = await getJson(firstPage);
  if (typeof page === 'number') return problemFor(page);

  return objectsOf(asArray(page.orderedItems ?? page.items));
}

function objectsOf(items: unknown[]): JsonLdObject[] {
  return items.filter((entry): entry is JsonLdObject => typeof entry === 'object' && entry !== null);
}

/**
 * Turn one `Create` activity into the shape ingest takes.
 *
 * Returns `null` for anything that is not this account publishing something
 * public and original — boosts, replies to nobody in particular, and content
 * warnings are all dropped here rather than downstream, because the reason for
 * dropping each is specific to ActivityPub and belongs next to the parsing.
 */
interface ParsedNote extends RemoteNote {
  /** Kept only long enough for {@link dedupeByUrl} to break a tie on it. */
  isArticle: boolean;
}

function noteFrom(activity: JsonLdObject, host: string, fallbackUser: string): ParsedNote | null {
  // `Announce` is a boost. The original is somebody else's post on some other
  // server, and xrend imports from sources a person chose, not from whatever
  // those people amplified.
  if (!typeOf(activity).includes('Create')) return null;

  const object = activity.object;
  // A bare id means the body is a fetch away. Not followed: it is nearly always
  // a boost target, and one outbox should cost one request per page.
  if (typeof object !== 'object' || object === null) return null;

  const note = object as JsonLdObject;
  const types = typeOf(note);
  const isArticle = types.includes('Article');
  if (!isArticle && !types.includes('Note')) return null;

  if (!isPublic(note) && !isPublic(activity)) return null;
  if (note.sensitive === true) return null;

  // A reply is half a conversation. `@poga 先休假` is a perfectly good thing to
  // say to someone and a meaningless card on its own — and the post it answers
  // lives on another server under someone else's name, so there is no honest
  // way to show the context here. Threads are not what a source subscription is
  // for; the top-level posts are.
  if (note.inReplyTo !== undefined && note.inReplyTo !== null) return null;

  // `summary` means two different things depending on the type, and getting it
  // backwards either drops every Matters article or strips a Mastodon content
  // warning off a post and shows it anyway:
  //
  //   Note     `summary` is the content warning. Skip the post — xrend has
  //            nowhere to put a warning, and un-warning it ignores the author.
  //   Article  `summary` is the abstract. It is the best short form we have,
  //            and there is no warning semantic on an Article at all.
  const summary = typeof note.summary === 'string' ? note.summary.trim() : '';
  if (!isArticle && summary) return null;

  const objectId = typeof note.id === 'string' ? note.id : null;
  const url = firstString(note.url) ?? objectId;
  if (!objectId || !url) return null;

  const text = isArticle ? articleText(note, summary) : htmlToText(note.content ?? '');
  if (!text.trim()) return null;

  const attributed = firstString(note.attributedTo) ?? firstString(activity.actor);
  const author = attributed ? safeUrl(attributed) : null;
  const authorHost = author?.hostname.toLowerCase() ?? host;
  const user = authorNameFrom(attributed) ?? fallbackUser;

  const published = typeof note.published === 'string' ? Date.parse(note.published) : Number.NaN;

  return {
    objectId,
    url,
    handle: `@${user}@${authorHost}`,
    host: authorHost,
    text,
    topics: hashtags(note),
    createdAt: Number.isFinite(published) ? published : Date.now(),
    isArticle,
  };
}

/**
 * Title plus abstract, rather than the first 420 characters of an essay.
 *
 * A Matters article is thousands of words; truncating the body would give a
 * card that starts mid-thought and stops mid-sentence. The title and abstract
 * are the author's own summary of the piece, and the card links to the full
 * text — which is the honest way to carry long-form writing in a short-form
 * feed. Falls back to the body only when there is no abstract to use.
 */
function articleText(note: JsonLdObject, summary: string): string {
  const title = typeof note.name === 'string' ? note.name.trim() : '';
  const abstract = htmlToText(summary) || htmlToText(note.content ?? '');
  if (title && abstract) return `${title}\n\n${abstract}`;
  return title || abstract;
}

function authorNameFrom(actorId: string | null): string | null {
  if (!actorId) return null;
  const url = safeUrl(actorId);
  const last = url?.pathname.split('/').filter(Boolean).at(-1);
  return last ? last.replace(/^@/, '') : null;
}

/**
 * Read one account's recent public posts.
 *
 * The `sampled` count is how many activities were actually looked at, so a
 * caller can tell "this account has nothing public" from "we never got a
 * response" — and say so, instead of rendering an empty list either way.
 */
export async function readOutbox(host: string, user: string): Promise<OutboxRead> {
  const actor = await resolveActor(host, user);
  if (typeof actor === 'string') return { ok: false, problem: actor };

  const outboxUrl = typeof actor.outbox === 'string' ? actor.outbox : null;
  if (!outboxUrl) return { ok: false, problem: 'unsupported' };
  if (safeUrl(outboxUrl)?.hostname.toLowerCase() !== host) return { ok: false, problem: 'unsupported' };

  const items = await outboxItems(outboxUrl);
  if (typeof items === 'string') return { ok: false, problem: items };

  const considered = items.slice(0, MAX_ITEMS);
  const found: ParsedNote[] = [];
  for (const activity of considered) {
    const note = noteFrom(activity, host, user);
    if (note) found.push(note);
  }

  return { ok: true, notes: dedupeByUrl(found), sampled: considered.length };
}

/**
 * One post per canonical URL, preferring the `Article`.
 *
 * Matters publishes each article twice — an `Article` carrying the title and
 * the author's own abstract, and a companion `Note` with the same material
 * crammed onto one line (`title: summary: url`) for Threads, which does not
 * render Articles. Both are legitimate activities with different ids and the
 * same `url`, so the id-keyed dedupe marker does not catch them and the feed
 * would show each article twice.
 *
 * The rule is the type, not the length: the companion note is *longer* than
 * `title\n\nabstract` because it has the URL glued to the end, so picking the
 * bigger string picks the worse card every time.
 */
function dedupeByUrl(notes: ParsedNote[]): RemoteNote[] {
  const byUrl = new Map<string, ParsedNote>();
  for (const note of notes) {
    const existing = byUrl.get(note.url);
    if (!existing || (note.isArticle && !existing.isArticle)) byUrl.set(note.url, note);
  }
  return [...byUrl.values()].map(({ isArticle: _isArticle, ...note }) => note);
}
