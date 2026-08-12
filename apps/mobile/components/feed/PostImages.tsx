// Pictures on a federated post.
//
// Everything here loads from somebody else's media host — xrend stores no
// images, so `image.url` points at the origin instance and `expo-image` fetches
// it directly. That is also why this component leans on the cache: a reader
// scrolling back up must not make another instance serve the same bytes twice,
// and disk caching is the difference between being a guest and being a burden.
//
// The two things it refuses to do are both rule 8. It does not guess an aspect
// ratio when the ingest did not learn one — an invented shape reserves the wrong
// box and then jumps — and it does not describe an image the author left
// undescribed. A picture that fails to load says so, rather than sitting there
// as an empty rounded rectangle that reads as a design choice.

import type { PostImage } from '@repo/core';
import { Image } from 'expo-image';
import { memo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { ThemedText } from '../themed';

interface PostImagesProps {
  images: PostImage[];
  /**
   * The 降溫器's visual damping, already computed by the card.
   *
   * Passed in rather than recomputed so a spiky post fades as one object. A
   * photograph the softener cannot read is still part of a post it did read.
   */
  opacity: number;
  /**
   * The post id, so a recycled row in a long list swaps its bitmap instead of
   * briefly showing the previous post's picture under the new post's text.
   */
  postId: string;
}

/**
 * Bounds on a single image's shape.
 *
 * A card is not a gallery: a 1:6 panorama at its true ratio is a hairline, and a
 * 6:1 tower pushes the rest of the post off the screen. Inside these limits the
 * box takes the image's own ratio and `cover` crops nothing; outside them it
 * crops, and the canonical post is one tap away in the attribution line below.
 */
const MIN_ASPECT = 0.8;
const MAX_ASPECT = 2.4;

/**
 * The box for an image whose dimensions never arrived.
 *
 * Paired with `contentFit: 'contain'`, which is the point: this ratio is ours,
 * not the picture's, so the picture is shown whole inside it. Letterboxing reads
 * as "this is the shape it is". Cropping to a made-up box would silently pick
 * which part of someone else's photograph to show.
 */
const UNKNOWN_ASPECT = 4 / 3;

function aspectOf(image: PostImage): number | null {
  if (image.width === null || image.height === null) return null;
  const ratio = image.width / image.height;
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  return Math.min(Math.max(ratio, MIN_ASPECT), MAX_ASPECT);
}

interface TileProps {
  image: PostImage;
  aspectRatio: number;
  /** `contain` exactly when {@link aspectRatio} is ours rather than the image's. */
  fit: 'cover' | 'contain';
  postId: string;
  index: number;
}

/**
 * One picture.
 *
 * Owns exactly one piece of state — whether this URL failed — because it is the
 * smallest component that can know and the only one that has to re-render for it
 * (rule 9). A failure is genuinely expected here and not an error case to
 * swallow: the bytes live on a server we do not control, and an author deleting
 * their own photo is them exercising a right, not a bug.
 */
function Tile({ image, aspectRatio, fit, postId, index }: TileProps) {
  const t = useT();
  const { theme } = useTheme();
  const [failed, setFailed] = useState(false);

  const box = [
    styles.tile,
    { aspectRatio, backgroundColor: theme.background.tertiary, borderColor: theme.glassBorder },
  ];

  if (failed) {
    return (
      <View style={[box, styles.failed]}>
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('post.image.failed')}
        </ThemedText>
      </View>
    );
  }

  return (
    <Image
      style={box}
      source={{ uri: image.url }}
      // The author's own description, or a generic label. Never a guess about
      // what is in the picture — `alt` is an alias for `accessibilityLabel`, so
      // this is what VoiceOver reads out.
      alt={image.alt ?? t('post.image.untitled')}
      // Real data from the origin instance — thirty-odd characters of the
      // author's actual image — so it is a true preview, not a shimmer standing
      // in for one.
      placeholder={image.blurhash ? { blurhash: image.blurhash } : undefined}
      placeholderContentFit="cover"
      contentFit={fit}
      // Disk *and* memory: scrolling a feed twice should cost the other server
      // nothing the second time.
      cachePolicy="memory-disk"
      recyclingKey={`${postId}:${index}`}
      transition={160}
      onError={() => setFailed(true)}
    />
  );
}

function PostImagesComponent({ images, opacity, postId }: PostImagesProps) {
  if (images.length === 0) return null;

  const single = images.length === 1 ? images[0] : undefined;
  if (single) {
    const aspect = aspectOf(single);
    return (
      <View style={{ opacity }}>
        <Tile
          image={single}
          aspectRatio={aspect ?? UNKNOWN_ASPECT}
          fit={aspect === null ? 'contain' : 'cover'}
          postId={postId}
          index={0}
        />
      </View>
    );
  }

  return (
    // Two columns of squares. Uniform tiles because the alternative — a mosaic
    // giving the first image more room — is an editorial claim about which of
    // someone else's pictures matters most.
    <View style={[styles.grid, { opacity }]}>
      {images.map((image, index) => (
        <View key={image.url} style={styles.cell}>
          <Tile image={image} aspectRatio={1} fit="cover" postId={postId} index={index} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: Spacing.xxs,
  },
  cell: {
    // Three images leave one alone on the second row at this width, which reads
    // as deliberate. Four fill both rows.
    width: '49.4%',
  },
  tile: {
    width: '100%',
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  failed: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export const PostImages = memo(PostImagesComponent);
