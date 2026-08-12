// The media parser is a trust boundary, so these are mostly tests about refusal.
//
// Every string reaching `attachments.ts` came from a server we do not run, and
// the URL it produces is handed to a native image loader on somebody's phone.
// What must hold: nothing but https, nothing but stills, nothing unbounded, and
// nothing inferred — an absent dimension stays absent rather than becoming a
// guessed aspect ratio (rule 8).

import { MAX_POST_IMAGES } from '@repo/core';
import { describe, expect, test } from 'bun:test';
import { imagesFromActivityPub, imagesFromMastodon } from '../src/fediverse/attachments';

const IMAGE = 'https://files.klog.tw/media/original/photo.jpg';
const PREVIEW = 'https://files.klog.tw/media/small/photo.jpg';

function mastodonImage(overrides: Record<string, unknown> = {}) {
  return {
    type: 'image',
    url: IMAGE,
    preview_url: PREVIEW,
    description: '一碗滷肉飯',
    blurhash: 'UFBWY6o8~qfhTKR:WCqk',
    meta: {
      original: { width: 2048, height: 1536 },
      small: { width: 460, height: 345 },
    },
    ...overrides,
  };
}

describe('imagesFromMastodon', () => {
  test('prefers the preview, and takes its dimensions from the matching meta entry', () => {
    // Not the original's 2048×1536: `width`/`height` describe the bytes at
    // `url`, and borrowing the other entry's numbers would describe a file we
    // are not loading.
    expect(imagesFromMastodon([mastodonImage()])).toEqual([
      {
        url: PREVIEW,
        width: 460,
        height: 345,
        alt: '一碗滷肉飯',
        blurhash: 'UFBWY6o8~qfhTKR:WCqk',
      },
    ]);
  });

  test('falls back to the original, with the original’s dimensions', () => {
    const images = imagesFromMastodon([mastodonImage({ preview_url: null })]);
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ url: IMAGE, width: 2048, height: 1536 });
  });

  test('drops everything that is not a still', () => {
    // All four are real values of Mastodon's `type`. `gifv` is the sharp one: it
    // is an mp4, so treating it as an image would render a broken tile.
    for (const type of ['video', 'gifv', 'audio', 'unknown']) {
      expect(imagesFromMastodon([mastodonImage({ type })])).toEqual([]);
    }
  });

  test('refuses anything that is not https', () => {
    for (const url of [
      'http://files.klog.tw/media/small/photo.jpg',
      'data:image/png;base64,iVBORw0KGgo=',
      'javascript:alert(1)',
      'file:///etc/passwd',
      '//files.klog.tw/photo.jpg',
      'not a url',
    ]) {
      expect(imagesFromMastodon([mastodonImage({ url, preview_url: url })])).toEqual([]);
    }
  });

  test('refuses a URL carrying credentials', () => {
    const url = 'https://user:secret@files.klog.tw/photo.jpg';
    expect(imagesFromMastodon([mastodonImage({ url, preview_url: url })])).toEqual([]);
  });

  test('caps the count instead of carrying whatever arrived', () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      mastodonImage({ preview_url: `${PREVIEW}?${index}` })
    );
    expect(imagesFromMastodon(many)).toHaveLength(MAX_POST_IMAGES);
  });

  test('draws the same photograph once', () => {
    expect(imagesFromMastodon([mastodonImage(), mastodonImage()])).toHaveLength(1);
  });

  test('half a dimension is no dimension', () => {
    // The card uses these as a ratio. A lone width reserves the wrong box while
    // looking like an answer, which is worse than admitting we do not know.
    const images = imagesFromMastodon([
      mastodonImage({ meta: { small: { width: 460, height: null } } }),
    ]);
    expect(images[0]).toMatchObject({ width: null, height: null });
  });

  test('a missing meta block means unknown dimensions, not defaults', () => {
    const images = imagesFromMastodon([mastodonImage({ meta: undefined })]);
    expect(images[0]).toMatchObject({ width: null, height: null });
  });

  test('rejects dimensions that are not plausibly a photograph', () => {
    for (const size of [{ width: 0, height: 10 }, { width: 460, height: 99_999 }, { width: 4.5, height: 3 }]) {
      const images = imagesFromMastodon([mastodonImage({ meta: { small: size } })]);
      expect(images[0]).toMatchObject({ width: null, height: null });
    }
  });

  test('an undescribed image gets null alt, never a generated one', () => {
    for (const description of [null, undefined, '', '   ']) {
      const images = imagesFromMastodon([mastodonImage({ description })]);
      expect(images[0]?.alt).toBeNull();
    }
  });

  test('bounds the strings a remote server controls', () => {
    const images = imagesFromMastodon([
      mastodonImage({ description: 'あ'.repeat(5000), blurhash: 'x'.repeat(500) }),
    ]);
    expect(images[0]?.alt?.length).toBe(1500);
    expect(images[0]?.blurhash?.length).toBe(128);
  });

  test('a URL longer than any real one is refused outright', () => {
    const url = `https://files.klog.tw/${'a'.repeat(3000)}.jpg`;
    expect(imagesFromMastodon([mastodonImage({ url, preview_url: url })])).toEqual([]);
  });

  test('survives shapes that are not a list of objects', () => {
    for (const input of [undefined, null, 'nope', 42, [null], ['string'], [[]]]) {
      expect(imagesFromMastodon(input)).toEqual([]);
    }
  });
});

describe('imagesFromActivityPub', () => {
  test('reads a Document', () => {
    expect(
      imagesFromActivityPub([
        {
          type: 'Document',
          mediaType: 'image/jpeg',
          url: IMAGE,
          name: '窗邊的貓',
          width: 1200,
          height: 900,
          blurhash: 'U5Ss50~q00%M',
        },
      ])
    ).toEqual([
      {
        url: IMAGE,
        width: 1200,
        height: 900,
        alt: '窗邊的貓',
        blurhash: 'U5Ss50~q00%M',
      },
    ]);
  });

  test('a bare Document with no metadata still renders, with nulls', () => {
    // The common case for an actor source that is not Mastodon. Poorer, not
    // broken — the card falls back to a fixed box and `contain`.
    const images = imagesFromActivityPub([
      { type: 'Document', mediaType: 'image/png', url: IMAGE },
    ]);
    expect(images[0]).toEqual({ url: IMAGE, width: null, height: null, alt: null, blurhash: null });
  });

  test('accepts `type: Image` when no mediaType is declared', () => {
    expect(imagesFromActivityPub([{ type: 'Image', url: IMAGE }])).toHaveLength(1);
  });

  test('refuses an undeclared attachment that only claims to be a Document', () => {
    expect(imagesFromActivityPub([{ type: 'Document', url: IMAGE }])).toEqual([]);
  });

  test('refuses SVG', () => {
    // `image/*` would have matched this. An SVG is markup with a scripting
    // history, and it is not worth carrying to show a photo.
    expect(
      imagesFromActivityPub([{ type: 'Document', mediaType: 'image/svg+xml', url: IMAGE }])
    ).toEqual([]);
  });

  test('refuses video and audio', () => {
    for (const mediaType of ['video/mp4', 'audio/mpeg', 'text/html', 'application/pdf']) {
      expect(imagesFromActivityPub([{ type: 'Document', mediaType, url: IMAGE }])).toEqual([]);
    }
  });

  test('unwraps the shapes ActivityPub allows a url to be', () => {
    const cases: unknown[] = [
      IMAGE,
      [IMAGE],
      { href: IMAGE },
      [{ href: IMAGE }],
      [{ nothing: true }, IMAGE],
    ];
    for (const url of cases) {
      const images = imagesFromActivityPub([{ type: 'Document', mediaType: 'image/webp', url }]);
      expect(images).toEqual([
        { url: IMAGE, width: null, height: null, alt: null, blurhash: null },
      ]);
    }
  });

  test('a single attachment does not have to be in an array', () => {
    expect(
      imagesFromActivityPub({ type: 'Document', mediaType: 'image/jpeg', url: IMAGE })
    ).toHaveLength(1);
  });

  test('applies the same https rule', () => {
    expect(
      imagesFromActivityPub([
        { type: 'Document', mediaType: 'image/jpeg', url: 'http://files.klog.tw/photo.jpg' },
      ])
    ).toEqual([]);
  });

  test('caps and dedupes like the other path', () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      type: 'Document',
      mediaType: 'image/jpeg',
      url: `${IMAGE}?${index}`,
    }));
    expect(imagesFromActivityPub([...many, ...many])).toHaveLength(MAX_POST_IMAGES);
  });
});
