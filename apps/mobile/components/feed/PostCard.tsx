import { CATEGORY_EMOJI, visualDamping, type Post } from "@repo/core";
import { Ionicons } from "@expo/vector-icons";
import { memo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { IconSize, Radius, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { relativeTime } from "../../libs/format";
import { useSession } from "../../libs/auth/use-session";
import { isDeviceFetchedPost } from "../../libs/fediverse";
import { useT } from "../../libs/i18n";
import { hapticsBridge } from "../../modules/haptics/hapticsBridge";
import { ThemedIconButton, ThemedSurface, ThemedText } from "../themed";
import { PostImages } from "./PostImages";
import { PostMenu } from "./PostMenu";
import { ReactionBar } from "./ReactionBar";
import { RemoteAttribution } from "./RemoteAttribution";
import { TopicChips } from "./TopicChips";

interface PostCardProps {
  post: Post;
  /** Settings → 總是顯示原文. Overrides the long-press toggle. */
  alwaysShowOriginal: boolean;
  onChanged: (post: Post) => void;
  /**
   * Drop the post from the list — deleted, reported into hiding, or its author
   * blocked. Omit it and the overflow menu is not offered at all, which is what
   * a screen showing a single already-removed post would want.
   */
  onRemoved?: (postId: string) => void;
  onAuthorBlocked?: (authorId: string) => void;
  /**
   * 「為什麼看到這篇」 and the local 多一點／少一點／避雷 sheet (§14.1). Only a
   * feed that ranked this card can explain it, so other screens leave it out.
   */
  onFeedback?: (post: Post) => void;
}

/**
 * The 字詞降溫器, visually.
 *
 * `visualDamping()` turns whatever heat survived softening into an opacity and a
 * font scale, so a post that is still spiky literally fades and shrinks. The
 * numbers come from @repo/core, which is also what the API scored the post with
 * — the card is not making up its own idea of how heated the text is.
 */
function PostCardComponent({
  post,
  alwaysShowOriginal,
  onChanged,
  onRemoved,
  onAuthorBlocked,
  onFeedback,
}: PostCardProps) {
  const t = useT();
  const { theme } = useTheme();
  const viewerId = useSession()?.userId ?? null;
  const [revealed, setRevealed] = useState(false);

  const damping = visualDamping(post.heat.score);
  const hasOriginal = post.originalText !== null;
  const showOriginal = hasOriginal && (alwaysShowOriginal || revealed);
  const deviceFetched = isDeviceFetchedPost(post);

  return (
    <ThemedSurface variant="card" style={styles.card}>
      {/* Category first, the way savori leads a card with its pill. The two
          conditional chips sit beside it because both are statements about the
          text directly underneath. */}
      <View style={styles.badges}>
        <View
          style={[styles.chip, { backgroundColor: theme.background.tertiary }]}
        >
          <ThemedText variant="captionSmall" tone="secondary">
            {CATEGORY_EMOJI[post.category]} {t(`category.${post.category}`)}
          </ThemedText>
        </View>

        {/* Only ever true in 「我的貼文」 — the feed, topics and search never
            return a hidden post. Drawn here rather than on that screen so a
            post can never be rendered as live anywhere while it is not. */}
        {post.hidden ? (
          <View
            style={[
              styles.chip,
              { backgroundColor: theme.background.tertiary },
            ]}
          >
            <ThemedText variant="captionSmall" tone="error">
              {t("post.hidden")}
            </ThemedText>
          </View>
        ) : null}

        {/* 暴力模式 content. Only reachable by an account that turned the mode
            on, but it still says so on the card: the whole app being red says
            "some of this is uncooled", and this says which. A raw post drawn
            like a cooled one would be the lie rule 8 is about. */}
        {post.raw ? (
          <View
            style={[
              styles.chip,
              { backgroundColor: theme.background.tertiary },
            ]}
          >
            <ThemedText variant="captionSmall" tone="error">
              {t("violent.badge")}
            </ThemedText>
          </View>
        ) : null}

        {post.softenedBy !== "none" ? (
          <View style={[styles.chip, { backgroundColor: theme.accentSoft }]}>
            {/* Says which softener ran. Never claims AI for a regex. */}
            <ThemedText variant="captionSmall" tone="secondary">
              {t("post.softened")} ·{" "}
              {t(`compose.cooled.engine.${post.softenedBy}`)}
            </ThemedText>
          </View>
        ) : null}
      </View>

      <Pressable
        onLongPress={() => {
          if (!hasOriginal) return;
          hapticsBridge.tap();
          setRevealed((current) => !current);
        }}
        delayLongPress={280}
        accessibilityRole={hasOriginal ? "button" : "text"}
        accessibilityLabel={hasOriginal ? t("post.showOriginal") : undefined}
      >
        <ThemedText
          variant="bodyLarge"
          scale={damping.fontScale}
          style={{ opacity: damping.opacity }}
        >
          {post.text}
        </ThemedText>
      </Pressable>

      {showOriginal && post.originalText ? (
        <View style={[styles.original, { borderLeftColor: theme.glassBorder }]}>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t("post.original")}
          </ThemedText>
          <ThemedText variant="bodySmall" tone="tertiary">
            {post.originalText}
          </ThemedText>
        </View>
      ) : null}

      {/* Under the text, above the topics — the pictures are part of what the
          author said, and the chips are metadata about it. Empty for every post
          written here: there is no upload path, so these only ever appear on a
          federated post, hotlinked from the instance it came from. Damped with
          the same number as the text so a spiky post fades as one object. */}
      <PostImages
        images={post.images}
        opacity={damping.opacity}
        postId={post.id}
      />

      <TopicChips topics={post.topics} />

      {post.remote ? (
        <RemoteAttribution remote={post.remote} deviceFetched={deviceFetched} />
      ) : null}

      {/* Author under the content, then the actions — savori's order. */}
      <View style={[styles.author, { borderTopColor: theme.glassBorder }]}>
        <ThemedText
          variant="titleSmall"
          tone="secondary"
          style={styles.handle}
          numberOfLines={1}
        >
          {/* The author's own display name when their server gave one — the
              handle stays beside it, because that is the part that is an
              address and cannot be impersonated by a nickname. */}
          {post.remote?.displayName
            ? `${post.remote.displayName} ${post.author.handle}`
            : post.author.handle}
        </ThemedText>
        <ThemedText variant="captionSmall" tone="tertiary">
          {relativeTime(t, post.createdAt)}
        </ThemedText>
        {onFeedback ? (
          <ThemedIconButton
            accessibilityLabel={t("feedback.open")}
            onPress={() => onFeedback(post)}
            icon={(color) => (
              <Ionicons name="sparkles-outline" size={IconSize.sm} color={color} />
            )}
          />
        ) : null}
        {onRemoved ? (
          <PostMenu
            post={post}
            isMine={post.author.id === viewerId}
            onRemoved={onRemoved}
            onAuthorBlocked={onAuthorBlocked}
          />
        ) : null}
      </View>

      {/* No reactions on a post xrend's server has never seen: there is
          nowhere to send one, and a bar that fails on tap is worse than none. */}
      {deviceFetched ? null : <ReactionBar post={post} onChanged={onChanged} />}
    </ThemedSurface>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: Spacing.cardPadding,
    gap: Spacing.sm,
  },
  author: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.sm,
  },
  handle: {
    flex: 1,
  },
  original: {
    borderLeftWidth: 2,
    paddingLeft: Spacing.sm,
    gap: Spacing.xxs,
  },
  badges: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.xxs,
  },
  chip: {
    paddingHorizontal: Spacing.xs,
    paddingVertical: 4,
    borderRadius: Radius.chip,
  },
});

export const PostCard = memo(PostCardComponent);
