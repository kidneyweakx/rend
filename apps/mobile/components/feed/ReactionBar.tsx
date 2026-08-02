import { REACTION_EMOJI, REACTION_KINDS, type Post, type ReactionKind } from '@repo/core';
import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Motion, Radius, Spacing, Typography } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { reactToPost } from '../../libs/api/rend';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedText } from '../themed';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

interface ReactionBarProps {
  post: Post;
  /** Called with the server's version of the post once the write lands. */
  onChanged: (post: Post) => void;
}

/**
 * 🧋 喝一口 / 🫠 融化了 / ☁️ 飄過 — and that is the entire interaction surface.
 * No likes, no reposts, no reply button, nothing that can be turned into a
 * scoreboard or a quote-dunk.
 */
function ReactionBarComponent({ post, onChanged }: ReactionBarProps) {
  const t = useT();
  const { theme } = useTheme();
  // Optimistic: the user's own tap shows immediately and is replaced by the
  // server's counts a moment later. If the write fails we snap back.
  const [pending, setPending] = useState<{ kind: ReactionKind | null; post: Post } | null>(null);

  const shown = pending?.post ?? post;

  const react = async (kind: ReactionKind) => {
    const next = shown.viewerReaction === kind ? null : kind;
    hapticsBridge.selection();

    const counts = { ...shown.reactions };
    if (shown.viewerReaction) counts[shown.viewerReaction] = Math.max(0, counts[shown.viewerReaction] - 1);
    if (next) counts[next] += 1;

    const optimistic: Post = { ...shown, reactions: counts, viewerReaction: next };
    setPending({ kind: next, post: optimistic });

    try {
      onChanged(await reactToPost(post.id, next));
    } catch {
      // Leave the real post untouched — the row snaps back to the server truth.
    } finally {
      setPending(null);
    }
  };

  return (
    <View style={styles.row}>
      {REACTION_KINDS.map((kind) => (
        <ReactionPill
          key={kind}
          emoji={REACTION_EMOJI[kind]}
          label={t(`reaction.${kind}`)}
          count={shown.reactions[kind]}
          active={shown.viewerReaction === kind}
          activeColor={theme.accentSoft}
          borderColor={theme.glassBorder}
          onPress={() => void react(kind)}
        />
      ))}
    </View>
  );
}

interface ReactionPillProps {
  emoji: string;
  label: string;
  count: number;
  active: boolean;
  activeColor: string;
  borderColor: string;
  onPress: () => void;
}

function ReactionPill({
  emoji,
  label,
  count,
  active,
  activeColor,
  borderColor,
  onPress,
}: ReactionPillProps) {
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <Animated.View style={animatedStyle}>
      <Pressable
        onPress={onPress}
        onPressIn={() => {
          scale.value = withSpring(0.92, Motion.spring);
        }}
        onPressOut={() => {
          scale.value = withSpring(1, Motion.springSoft);
        }}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: active }}
        style={[
          styles.pill,
          {
            backgroundColor: active ? activeColor : 'transparent',
            borderColor: active ? 'transparent' : borderColor,
          },
        ]}>
        <Text style={styles.emoji}>{emoji}</Text>
        {count > 0 ? (
          <ThemedText variant="caption" tone={active ? 'primary' : 'tertiary'}>
            {count}
          </ThemedText>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xxs,
    // 44 tall keeps the touch target legal even though the pill looks smaller.
    minHeight: 44,
    minWidth: 56,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  emoji: {
    ...Typography.bodyMedium,
    lineHeight: 20,
  },
});

export const ReactionBar = memo(ReactionBarComponent);
