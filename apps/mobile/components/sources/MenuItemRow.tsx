import type { PostCategory, SourceRef } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { IconSize, Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { MiniCup } from '../cups/art/Glyphs';
import { categoryTint, teaPalette } from '../cups/art/palette';
import { ThemedText } from '../themed';

export interface MenuItemRowProps {
  source: SourceRef;
  /** `null` when nobody has declared one yet — the cup is drawn plain. */
  category: PostCategory | null;
  title?: string;
  detail?: string | null;
  onList?: boolean;
  onPress: () => void;
}

/** One line on 聯邦飲料單: a cup the colour of its category, and its name. */
export function MenuItemRow({ source, category, title, detail, onList = false, onPress }: MenuItemRowProps) {
  const { theme, isDark } = useTheme();
  const t = useT();
  const palette = useMemo(
    () => teaPalette(theme, isDark, category ? categoryTint(theme, category) : theme.text.tertiary),
    [theme, isDark, category]
  );
  const name = title ?? (source.kind === 'tag' ? `#${source.tag}` : `@${source.user}`);
  const kind = t(source.kind === 'actor' ? 'fediverse.detail.kind.actor' : 'fediverse.detail.kind.tag');
  const facts = [kind, source.host, category ? t(`category.${category}`) : null]
    .filter(Boolean)
    .join(' · ');

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, facts, onList ? t('menu.onList') : null].filter(Boolean).join(', ')}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: theme.background.secondary,
          borderColor: theme.glassBorder,
          opacity: pressed ? 0.85 : 1,
        },
      ]}>
      <MiniCup palette={palette} size={36} pearls={source.kind === 'tag' ? 3 : 1} />
      <View style={styles.text}>
        <ThemedText variant="titleSmall" numberOfLines={1}>
          {name}
        </ThemedText>
        <ThemedText variant="captionSmall" tone="tertiary" numberOfLines={1}>
          {facts}
        </ThemedText>
        {detail ? (
          <ThemedText variant="captionSmall" tone="secondary" numberOfLines={2}>
            {detail}
          </ThemedText>
        ) : null}
      </View>
      {onList ? (
        <Ionicons name="checkmark-circle" size={IconSize.sm} color={theme.status.success} />
      ) : (
        <Ionicons name="chevron-forward" size={IconSize.sm} color={theme.text.tertiary} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minHeight: Size.recommendedTouchTarget,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1, gap: 2 },
});
