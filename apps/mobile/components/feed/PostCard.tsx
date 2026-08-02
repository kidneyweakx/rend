import { CATEGORY_EMOJI, visualDamping, type Post } from '@repo/core';
import { memo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { relativeTime } from '../../libs/format';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedSurface, ThemedText } from '../themed';
import { ReactionBar } from './ReactionBar';
import { RemoteAttribution } from './RemoteAttribution';
import { TopicChips } from './TopicChips';

interface PostCardProps {
  post: Post;
  /** Settings → 總是顯示原文. Overrides the long-press toggle. */
  alwaysShowOriginal: boolean;
  onChanged: (post: Post) => void;
}

/**
 * The 字詞降溫器, visually.
 *
 * `visualDamping()` turns whatever heat survived softening into an opacity and a
 * font scale, so a post that is still spiky literally fades and shrinks. The
 * numbers come from @repo/core, which is also what the API scored the post with
 * — the card is not making up its own idea of how heated the text is.
 */
function PostCardComponent({ post, alwaysShowOriginal, onChanged }: PostCardProps) {
  const t = useT();
  const { theme } = useTheme();
  const [revealed, setRevealed] = useState(false);

  const damping = visualDamping(post.heat.score);
  const hasOriginal = post.originalText !== null;
  const showOriginal = hasOriginal && (alwaysShowOriginal || revealed);

  return (
    <ThemedSurface variant="card" style={styles.card}>
      <View style={styles.header}>
        <ThemedText variant="titleSmall" tone="secondary">
          {post.author.handle}
        </ThemedText>
        <ThemedText variant="captionSmall" tone="tertiary">
          {relativeTime(t, post.createdAt)}
        </ThemedText>
      </View>

      <Pressable
        onLongPress={() => {
          if (!hasOriginal) return;
          hapticsBridge.tap();
          setRevealed((current) => !current);
        }}
        delayLongPress={280}
        accessibilityRole={hasOriginal ? 'button' : 'text'}
        accessibilityLabel={hasOriginal ? t('post.showOriginal') : undefined}>
        <ThemedText
          variant="bodyLarge"
          scale={damping.fontScale}
          style={{ opacity: damping.opacity }}>
          {post.text}
        </ThemedText>
      </Pressable>

      {showOriginal && post.originalText ? (
        <View style={[styles.original, { borderLeftColor: theme.glassBorder }]}>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('post.original')}
          </ThemedText>
          <ThemedText variant="bodySmall" tone="tertiary">
            {post.originalText}
          </ThemedText>
        </View>
      ) : null}

      <TopicChips topics={post.topics} />

      {post.remote ? <RemoteAttribution remote={post.remote} /> : null}

      <View style={styles.footer}>
        <View style={styles.badges}>
          <View style={[styles.chip, { backgroundColor: theme.background.tertiary }]}>
            <ThemedText variant="captionSmall" tone="secondary">
              {CATEGORY_EMOJI[post.category]} {t(`category.${post.category}`)}
            </ThemedText>
          </View>

          {post.softenedBy !== 'none' ? (
            <View style={[styles.chip, { backgroundColor: theme.accentSoft }]}>
              {/* Says which softener ran. Never claims AI for a regex. */}
              <ThemedText variant="captionSmall" tone="secondary">
                {t('post.softened')} · {t(`compose.cooled.engine.${post.softenedBy}`)}
              </ThemedText>
            </View>
          ) : null}
        </View>

        <ReactionBar post={post} onChanged={onChanged} />
      </View>
    </ThemedSurface>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: Spacing.cardPadding,
    gap: Spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.xs,
  },
  original: {
    borderLeftWidth: 2,
    paddingLeft: Spacing.sm,
    gap: Spacing.xxs,
  },
  footer: {
    gap: Spacing.sm,
  },
  badges: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xxs,
  },
  chip: {
    paddingHorizontal: Spacing.xs,
    paddingVertical: 4,
    borderRadius: Radius.chip,
  },
});

export const PostCard = memo(PostCardComponent);
