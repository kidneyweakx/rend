// Reading the pictures off somebody else's post.
//
// xrend does not host these. What is stored is a URL on the origin instance's
// own media host, and the phone loads it from there — so this file is the entire
// media pipeline, and it is a parser. There is no upload endpoint, no R2 object,
// no proxy and no resizing.
//
// That decision is what makes this file the trust boundary. Every string here
// came from a server we do not run, and one of them is about to be handed to a
// native image loader on a user's phone, so nothing is passed through on the
// strength of looking plausible:
//
//   * `https:` only. `http:` would downgrade a reader's connection and announce
//     what they are reading to anyone on the path; `data:` and friends are not
//     locations at all.
//   * Raster images only. A video is not a still, and an SVG is a document with
//     a scripting history — neither is worth carrying to show a photo.
//   * Bounded: four per post, and a ceiling on every string, because these end
//     up in a D1 column whose size is decided by other people's servers.
//   * Nothing is inferred. No dimensions means null dimensions, not a guessed
//     aspect ratio; no `description` means null alt text, not a generated one.
//     The card is built to handle not knowing (rule 8).
//
// Two callers, because the two ways into xrend see different documents:
// `mastodon.ts` reads a client-API `media_attachment`, `outbox.ts` reads an
// ActivityPub `Document`.

import { MAX_POST_IMAGES, type PostImage } from '../schemas';
import { asArray, firstString, safeUrl, typeOf } from './jsonld';

/**
 * Long enough for any real signed media URL, short enough that a hostile one
 * cannot bloat the row. Mastodon's presigned S3 URLs run to a few hundred bytes.
 */
const MAX_URL_LENGTH = 2048;

/** Mastodon's own limit on `description`. */
const MAX_ALT_LENGTH = 1500;

/** A BlurHash for a 4×3 component grid is ~30 characters. */
const MAX_BLURHASH_LENGTH = 128;

/** Anything outside this is not a photograph, it is a mistake or a probe. */
const MAX_DIMENSION = 20_000;

/**
 * What a still image can be.
 *
 * An allowlist rather than `image/*` because that pattern also matches
 * `image/svg+xml`, and an SVG from an untrusted instance is markup we would be
 * asking a native renderer to interpret in order to display what is supposed to
 * be a picture. Every format Mastodon, Misskey and Pixelfed actually serve is
 * here.
 */
const IMAGE_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
]);

function cleanUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;

  const parsed = safeUrl(trimmed);
  // `https:` only, and no embedded credentials — a URL carrying a username is
  // not something we want a phone to send to a third-party host.
  if (!parsed || parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;

  return trimmed;
}

function cleanText(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
}

function cleanDimension(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < 1 || value > MAX_DIMENSION) return null;
  return value;
}

/**
 * Both dimensions or neither.
 *
 * The card uses these as an aspect ratio, and half a ratio is worse than none:
 * it is a value that looks like an answer and reserves the wrong box.
 */
function dimensionsOf(
  width: unknown,
  height: unknown
): { width: number | null; height: number | null } {
  const w = cleanDimension(width);
  const h = cleanDimension(height);
  if (w === null || h === null) return { width: null, height: null };
  return { width: w, height: h };
}

/**
 * Cap the count and drop repeats.
 *
 * Duplicates are not hypothetical: an instance that lists both a thumbnail and
 * an original under two entries pointing at the same object would otherwise draw
 * the same photograph twice.
 */
function finalise(candidates: (PostImage | null)[]): PostImage[] {
  const seen = new Set<string>();
  const images: PostImage[] = [];

  for (const image of candidates) {
    if (!image || seen.has(image.url)) continue;
    seen.add(image.url);
    images.push(image);
    // Cut at the ceiling rather than carrying an unbounded list. The rest are
    // still on the canonical post, which every remote card links to.
    if (images.length >= MAX_POST_IMAGES) break;
  }

  return images;
}

/** One entry of Mastodon's `media_attachments`. */
export interface MastodonAttachment {
  type?: unknown;
  url?: unknown;
  preview_url?: unknown;
  description?: unknown;
  blurhash?: unknown;
  meta?: unknown;
}

function metaSize(meta: unknown, key: 'small' | 'original'): { width: unknown; height: unknown } {
  if (typeof meta !== 'object' || meta === null) return { width: null, height: null };
  const entry = (meta as Record<string, unknown>)[key];
  if (typeof entry !== 'object' || entry === null) return { width: null, height: null };
  const size = entry as { width?: unknown; height?: unknown };
  return { width: size.width, height: size.height };
}

/**
 * Mastodon's client API shape.
 *
 * `preview_url` is preferred over `url`, and the reason is a product one as much
 * as a technical one. The original is what Mastodon stored, which on a modern
 * phone camera is several megabytes; a feed that pulled four of those per card
 * would be an expensive scroll for the reader and an impolite one for an
 * instance donating its bandwidth to us. Mastodon's own timeline shows the
 * preview, and xrend is the app with a capybara telling people to stop
 * scrolling — a sharper photograph is not the axis it competes on.
 *
 * The dimensions are read from the entry matching the URL that was chosen, never
 * borrowed from the other one: `width`/`height` describe the bytes at `url`.
 */
export function imagesFromMastodon(attachments: unknown): PostImage[] {
  return finalise(
    asArray(attachments).map((entry): PostImage | null => {
      if (typeof entry !== 'object' || entry === null) return null;
      const attachment = entry as MastodonAttachment;

      // `gifv`, `video`, `audio` and `unknown` are all real values here. Only a
      // still is something this pipeline can honestly render.
      if (attachment.type !== 'image') return null;

      const preview = cleanUrl(attachment.preview_url);
      const url = preview ?? cleanUrl(attachment.url);
      if (!url) return null;

      const size = metaSize(attachment.meta, preview ? 'small' : 'original');

      return {
        url,
        ...dimensionsOf(size.width, size.height),
        alt: cleanText(attachment.description, MAX_ALT_LENGTH),
        blurhash: cleanText(attachment.blurhash, MAX_BLURHASH_LENGTH),
      };
    })
  );
}

/**
 * ActivityPub `attachment`, which is the only way in for an actor source.
 *
 * Poorer than the Mastodon shape and that is fine: a `Document` frequently
 * carries no dimensions and no blurhash, so those are null and the card falls
 * back to a fixed box. Mastodon's own AP representation does include
 * `toot:blurhash`, so an actor source on a Mastodon instance gets the good path
 * anyway.
 *
 * Here `url` may be a string, an array, or a `Link` object — hence `firstString`
 * rather than a cast.
 */
export function imagesFromActivityPub(attachment: unknown): PostImage[] {
  return finalise(
    asArray(attachment).map((entry): PostImage | null => {
      if (typeof entry !== 'object' || entry === null) return null;
      const document = entry as {
        type?: unknown;
        mediaType?: unknown;
        url?: unknown;
        name?: unknown;
        blurhash?: unknown;
        width?: unknown;
        height?: unknown;
      };

      const mediaType =
        typeof document.mediaType === 'string' ? document.mediaType.trim().toLowerCase() : null;

      // A declared type is believed when it is a raster image. When there is
      // none, `type: Image` is the only remaining claim that this is a picture —
      // and it is a claim we accept, because the URL still has to survive
      // `cleanUrl` and the loader still has to decode it.
      const declared = mediaType ? IMAGE_MEDIA_TYPES.has(mediaType) : typeOf(document).includes('Image');
      if (!declared) return null;

      const url = cleanUrl(firstString(document.url));
      if (!url) return null;

      return {
        url,
        ...dimensionsOf(document.width, document.height),
        // `name` on an attachment is the alt text. Same field Mastodon fills
        // from the description box.
        alt: cleanText(document.name, MAX_ALT_LENGTH),
        blurhash: cleanText(document.blurhash, MAX_BLURHASH_LENGTH),
      };
    })
  );
}
