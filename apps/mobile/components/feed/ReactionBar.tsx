import { REACTION_EMOJI, REACTION_KINDS, type Post, type ReactionKind } from '@repo/core';
import { memo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Motion, Radius, Spacing, Typography } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { reactToPost } from '../../libs/api/xrend';
import { useCanWrite } from '../../libs/auth/use-can-write';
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
  const { requireAccount } = useCanWrite();

  // Only the caller's own selection is optimistic. Their tap is a fact we
  // already know; the *counts* are not, and a number invented before the write
  // lands is a fabricated statistic (rule 8). Counts move only when the server
  // says so — which is a beat later, and fine, because nothing here is a race.
  const [pendingKind, setPendingKind] = useState<ReactionKind | null | undefined>(undefined);
  // Taps are serialised: two overlapping PUTs can complete out of order and
  // leave the row showing the earlier intent.
  const inFlight = useRef(false);

  const selected = pendingKind === undefined ? post.viewerReaction : pendingKind;

  const react = async (kind: ReactionKind) => {
    if (inFlight.current) return;
    // Before the optimistic selection, not after: a guest must not see the pill
    // light up for a reaction that was never going to be written.
    if (!requireAccount()) return;

    const next = selected === kind ? null : kind;
    hapticsBridge.selection();
    setPendingKind(next);
    inFlight.current = true;

    try {
      onChanged(await reactToPost(post.id, next));
    } catch {
      // The write did not happen, so neither did the selection.
      setPendingKind(undefined);
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <View style={styles.row}>
      {REACTION_KINDS.map((kind) => (
        <ReactionPill
          key={kind}
          emoji={REACTION_EMOJI[kind]}
          label={t(`reaction.${kind}`)}
          count={post.reactions[kind]}
          active={selected === kind}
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
