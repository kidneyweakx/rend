import { CATEGORY_EMOJI, POST_CATEGORIES, type PostCategory } from '@repo/core';
import { Pressable, StyleSheet, View } from 'react-native';
import { Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { readableTextOn, ThemedText } from '../themed';

interface CategoryPickerProps {
  value: PostCategory;
  onChange: (category: PostCategory) => void;
  /** In 宵夜模式 every category except 食物和平條約 is disabled, not hidden. */
  allowed: readonly PostCategory[];
}

export function CategoryPicker({ value, onChange, allowed }: CategoryPickerProps) {
  const t = useT();
  const { theme } = useTheme();

  return (
    <View style={styles.row}>
      {POST_CATEGORIES.map((category) => {
        const selected = category === value;
        const enabled = allowed.includes(category);

        return (
          <Pressable
            key={category}
            disabled={!enabled}
            onPress={() => {
              hapticsBridge.selection();
              onChange(category);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected, disabled: !enabled }}
            style={[
              styles.chip,
              {
                backgroundColor: selected ? theme.accent : theme.background.tertiary,
                opacity: enabled ? 1 : 0.35,
              },
            ]}>
            <ThemedText
              variant="captionSmall"
              style={selected ? { color: readableTextOn(theme.accent) } : undefined}
              tone={selected ? 'primary' : 'secondary'}>
              {CATEGORY_EMOJI[category]} {t(`category.${category}`)}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  chip: {
    justifyContent: 'center',
    minHeight: Size.minTouchTarget,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.chip,
  },
});
