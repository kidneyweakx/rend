import { Ionicons } from "@expo/vector-icons";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { Cup } from "@repo/core";
import { Radius, Size, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { useT } from "../../libs/i18n";
import { ThemedIconButton, ThemedText } from "../themed";

export interface CupSwitcherProps {
  cups: readonly Cup[];
  activeCupId: string;
  onAdd?: () => void;
  onSelect: (cupId: string) => void;
}

export function CupSwitcher({
  cups,
  activeCupId,
  onAdd,
  onSelect,
}: CupSwitcherProps) {
  const { theme } = useTheme();
  const t = useT();

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.content}
    >
      {cups
        .slice()
        .sort((left, right) => left.order - right.order)
        .map((cup) => {
          const selected = cup.id === activeCupId;
          return (
            <Pressable
              key={cup.id}
              accessibilityLabel={cup.name}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => onSelect(cup.id)}
              style={[
                styles.item,
                {
                  backgroundColor: selected
                    ? theme.accentSoft
                    : theme.background.secondary,
                  borderColor: selected ? theme.accent : theme.glassBorder,
                },
              ]}
            >
              <View
                style={[styles.dot, { backgroundColor: selected ? theme.accent : theme.text.tertiary }]}
              />
              <ThemedText
                variant="titleSmall"
                tone={selected ? "primary" : "secondary"}
                numberOfLines={1}
              >
                {cup.name}
              </ThemedText>
            </Pressable>
          );
        })}
      {onAdd ? (
        <ThemedIconButton
          accessibilityLabel={t("cups.add")}
          accessibilityRole="button"
          color={theme.accent}
          icon={(color, size) => <Ionicons name="add" color={color} size={size} />}
          onPress={onAdd}
          style={[styles.add, { borderColor: theme.glassBorder }]}
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    alignItems: "center",
    gap: Spacing.xs,
    paddingHorizontal: Spacing.screenPadding,
  },
  item: {
    alignItems: "center",
    flexDirection: "row",
    gap: Spacing.xs,
    maxWidth: 180,
    minHeight: Size.recommendedTouchTarget,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: Radius.full,
  },
  add: {
    borderWidth: 1,
    borderRadius: Radius.full,
  },
});
