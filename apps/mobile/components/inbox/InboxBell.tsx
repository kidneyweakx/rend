import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback } from "react";
import { StyleSheet, View } from "react-native";
import { IconSize, Radius, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { refreshInboxUnread, useInboxUnread } from "../../libs/inbox/react";
import { useT } from "../../libs/i18n";
import { readableTextOn, ThemedIconButton, ThemedText } from "../themed";

/** Past this the badge says 「99+」 — the exact number is on the inbox screen. */
const BADGE_MAX = 99;

/**
 * The Home header's Info Inbox entry (§9.2) with its local unread badge.
 *
 * The bell draws on frame 1; the number joins it once SQLite answers. Until then
 * there is no badge rather than a guessed one (rule 8). Nothing here requests
 * notification permission — that is the OS alert phase, not this one.
 */
export function InboxBell() {
  const t = useT();
  const router = useRouter();
  const { theme } = useTheme();
  const unread = useInboxUnread();

  useFocusEffect(
    useCallback(() => {
      void refreshInboxUnread();
    }, []),
  );

  const count = unread ?? 0;
  const badgeText = count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);

  return (
    <View style={styles.root}>
      <ThemedIconButton
        accessibilityLabel={
          count > 0 ? t("inbox.unread", { count }) : t("inbox.open")
        }
        onPress={() => router.push("/inbox")}
        icon={(color, size) => (
          <Ionicons
            name={count > 0 ? "notifications" : "notifications-outline"}
            size={Math.min(size, IconSize.md)}
            color={color}
          />
        )}
      />
      {count > 0 ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={[styles.badge, { backgroundColor: theme.accent }]}
        >
          <ThemedText
            variant="captionSmall"
            style={{ color: readableTextOn(theme.accent) }}
          >
            {badgeText}
          </ThemedText>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // The header row aligns its text on the baseline; the bell centres instead.
  root: {
    alignSelf: "center",
  },
  badge: {
    position: "absolute",
    top: Spacing.xxs,
    right: Spacing.xxs,
    minWidth: 18,
    height: 18,
    paddingHorizontal: Spacing.xxs,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: Radius.full,
  },
});
