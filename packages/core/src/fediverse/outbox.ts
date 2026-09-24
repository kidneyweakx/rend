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

import type { SourceProblem } from '../schemas';
import { imagesFromActivityPub } from './attachments';
import { htmlToText } from './html';
import { fetchText, type FediverseReadOptions } from './http';
import type { RemoteNote } from './ingest';
import { asArray, firstString, safeUrl, typeOf } from './jsonld';
import { cleanDisplayName } from './mastodon';
import { problemForStatus, windowOf, type CoveredWindow } from './window';

const ACCEPT =
  'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"';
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
  | { ok: true; notes: RemoteNote[]; sampled: number; window: CoveredWindow | null }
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
  attachment?: unknown;
  object?: unknown;
  actor?: unknown;
  inReplyTo?: unknown;
  outbox?: string;
  preferredUsername?: string;
  orderedItems?: unknown;
  items?: unknown;
  first?: unknown;
}

async function getJson(url: string, options: FediverseReadOptions): Promise<JsonLdObject | number> {
  const fetched = await fetchText(url, { accept: ACCEPT }, { maxBytes: MAX_BODY_BYTES, ...options });
  if (!fetched.ok) return fetched.status;

  try {
    const parsed: unknown = JSON.parse(fetched.text);
    return typeof parsed === 'object' && parsed !== null ? (parsed as JsonLdObject) : 415;
  } catch {
    // A server that answers an activity+json request with HTML is not speaking
    // ActivityPub here, whatever it serves elsewhere.
    return 415;
  }
}

/** HTTP status → the reason we are willing to show someone. */
function problemFor(status: number): SourceProblem {
  // 413 / 415 are ours: too big, or not a JSON object — a server that does not
  // speak this here, not one that is down or wants credentials.
  if (status === 413 || status === 415) return 'unsupported';
  return problemForStatus(status);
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
async function resolveActor(
  host: string,
  user: string,
  options: FediverseReadOptions
): Promise<JsonLdObject | SourceProblem> {
  const finger = await getJson(
    `https://${host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${user}@${host}`)}`,
    options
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

  const actor = await getJson(actorUrl, options);
  return typeof actor === 'number' ? problemFor(actor) : actor;
}

/**
 * Fetch the items of an outbox, following the one hop to its first page.
 *
 * Three shapes in the wild, all legal: Mastodon's `OrderedCollection` whose
 * items live on a separate page (`first` is a URL), Pleroma's whose `first` is
 * the page itself embedded, and Matters' that carries `orderedItems` inline.
 */
async function outboxItems(
  outboxUrl: string,
  options: FediverseReadOptions
): Promise<JsonLdObject[] | SourceProblem> {
  const collection = await getJson(outboxUrl, options);
  if (typeof collection === 'number') return problemFor(collection);

  const inline = asArray(collection.orderedItems ?? collection.items);
  if (inline.length > 0) return objectsOf(inline);

  const first = collection.first;
  if (typeof first === 'object' && first !== null && !Array.isArray(first)) {
    const embedded = first as JsonLdObject;
    const items = asArray(embedded.orderedItems ?? embedded.items);
    if (items.length > 0) return objectsOf(items);
  }

  const firstPage = firstString(first) ?? `${outboxUrl}?page=true`;
  // The page has to live where the collection does, for the same reason the
  // actor has to live where WebFinger said.
  if (safeUrl(firstPage)?.hostname.toLowerCase() !== safeUrl(outboxUrl)?.hostname.toLowerCase()) {
    return 'unsupported';
  }
  const page = await getJson(firstPage, options);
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

interface OutboxAuthor {
  /** The actor document's id — what `attributedTo` says when the post is theirs. */
  actorId: string | null;
  /** `preferredUsername`, which is the handle; the id's last segment may not be. */
  user: string;
  displayName: string | null;
}

function noteFrom(activity: JsonLdObject, host: string, author: OutboxAuthor): ParsedNote | null {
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

  const attributed = firstString(note.attributedTo) ?? firstString(activity.actor);

  // A reply is half a conversation. `@poga 先休假` is a perfectly good thing to
  // say to someone and a meaningless card on its own — and the post it answers
  // lives on another server under someone else's name, so there is no honest
  // way to show the context here. The exception is a reply to *their own* post:
  // that is the next part of the author's thread, and as much theirs as the
  // first. An outbox only lists its owner's posts, so a reply whose target is on
  // the owner's own id space is the owner continuing themselves.
  if (note.inReplyTo !== undefined && note.inReplyTo !== null) {
    const target = firstString(note.inReplyTo);
    const selfThread =
      target !== null &&
      author.actorId !== null &&
      attributed === author.actorId &&
      isUnder(target, author.actorId);
    if (!selfThread) return null;
  }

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

  const authorUrl = attributed ? safeUrl(attributed) : null;
  const authorHost = authorUrl?.hostname.toLowerCase() ?? host;
  // The outbox owner's own posts take their name from the actor document, not
  // the id: Misskey ids are `/users/<internal id>`, and reading a handle off
  // that path would attribute every Misskey post to `@9abcxyz`.
  const own = attributed === null || attributed === author.actorId;
  const user = own ? author.user : (authorNameFrom(attributed) ?? author.user);

  const published = typeof note.published === 'string' ? Date.parse(note.published) : Number.NaN;

  return {
    objectId,
    url,
    handle: `@${user}@${authorHost}`,
    host: authorHost,
    displayName: own ? author.displayName : null,
    text,
    topics: hashtags(note),
    // Read off the note, not the activity: the pictures belong to the object the
    // author published, and a `Create` wrapper carries none of its own.
    images: imagesFromActivityPub(note.attachment),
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

/** Same origin and a path under the actor's own — `https://h/users/a/statuses/1` is under `https://h/users/a`. */
function isUnder(objectId: string, actorId: string): boolean {
  const object = safeUrl(objectId);
  const actor = safeUrl(actorId);
  if (!object || !actor) return false;
  if (object.origin !== actor.origin) return false;
  return object.pathname === actor.pathname || object.pathname.startsWith(`${actor.pathname}/`);
}

function publishedAt(activity: JsonLdObject): number {
  const object = activity.object;
  const inner =
    typeof object === 'object' && object !== null ? (object as JsonLdObject).published : undefined;
  const value = typeof inner === 'string' ? inner : activity.published;
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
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
export async function readOutbox(
  host: string,
  user: string,
  options: FediverseReadOptions = {}
): Promise<OutboxRead> {
  const actor = await resolveActor(host, user, options);
  if (typeof actor === 'string') return { ok: false, problem: actor };

  const outboxUrl = typeof actor.outbox === 'string' ? actor.outbox : null;
  if (!outboxUrl) return { ok: false, problem: 'unsupported' };
  if (safeUrl(outboxUrl)?.hostname.toLowerCase() !== host) return { ok: false, problem: 'unsupported' };

  const items = await outboxItems(outboxUrl, options);
  if (typeof items === 'string') return { ok: false, problem: items };

  // Newest first before cutting. Mastodon pages already are; an inline
  // collection (Matters) promises no order at all, and slicing an oldest-first
  // list would read someone's first forty posts forever and never their new one.
  const considered = [...items]
    .sort((a, b) => (publishedAt(b) || 0) - (publishedAt(a) || 0))
    .slice(0, MAX_ITEMS);

  const author: OutboxAuthor = {
    actorId: typeof actor.id === 'string' ? actor.id : null,
    user:
      typeof actor.preferredUsername === 'string' && actor.preferredUsername.trim()
        ? actor.preferredUsername.trim()
        : user,
    displayName: cleanDisplayName(actor.name),
  };

  const found: ParsedNote[] = [];
  for (const activity of considered) {
    const note = noteFrom(activity, host, author);
    if (note) found.push(note);
  }

  return {
    ok: true,
    notes: dedupeByUrl(found),
    sampled: considered.length,
    window: windowOf(considered.map(publishedAt)),
  };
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
