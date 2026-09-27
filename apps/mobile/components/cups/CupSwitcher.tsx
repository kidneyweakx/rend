import { Ionicons } from "@expo/vector-icons";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet } from "react-native";
import { MAX_CUPS, type Cup } from "@repo/core";
import { Radius, Size, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { useT } from "../../libs/i18n";
import { ThemedIconButton, ThemedText } from "../themed";
import { MiniCup } from "./art/Glyphs";
import { teaPalette } from "./art/palette";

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
  const { theme, isDark } = useTheme();
  const t = useT();
  const brewed = useMemo(() => teaPalette(theme, isDark), [theme, isDark]);
  const plain = useMemo(
    () => teaPalette(theme, isDark, theme.text.tertiary),
    [theme, isDark],
  );
  const full = cups.length >= MAX_CUPS;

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
              <MiniCup
                palette={selected ? brewed : plain}
                size={22}
                pearls={Math.min(4, cup.toppings.length)}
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
      {onAdd && full ? (
        // §9.3: full is said in words, and the tap still answers — with how
        // to manage the two there are, never with a paywall.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("cups.limit")}
          onPress={onAdd}
          style={[styles.full, { borderColor: theme.glassBorder }]}
        >
          <ThemedText variant="captionSmall" tone="tertiary">
            {t("cups.limit")}
          </ThemedText>
        </Pressable>
      ) : onAdd ? (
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
  full: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: Size.minTouchTarget,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderStyle: "dashed",
  },
  add: {
    borderWidth: 1,
    borderRadius: Radius.full,
  },
});
