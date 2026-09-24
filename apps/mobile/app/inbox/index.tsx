import { allowedCategoriesAt, feedModeAt } from "@repo/core";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ThemedButton, ThemedSurface, ThemedText } from "../../components/themed";
import { Radius, Spacing, bottomPad } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import {
  localProfileKey,
  markAllInboxRead,
  openAlgorithmDatabase,
  readInboxItems,
  type InboxItem,
} from "../../libs/algorithm";
import { useCups } from "../../libs/cups";
import { relativeTime } from "../../libs/format";
import { refreshInboxUnread } from "../../libs/inbox/react";
import { useT } from "../../libs/i18n";
import { prefs } from "../../libs/storage";

type InboxState =
  | { kind: "loading" }
  | { kind: "ready"; items: InboxItem[] }
  | { kind: "error" };

/**
 * The Local Info Inbox (§15.2) — the one authoritative record of what the
 * info alerts found. Every row is a real post that matched a topping somebody
 * turned the bell on for; with none, the screen says so instead of filling up.
 */
export default function InboxScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { state: cups } = useCups();
  const [state, setState] = useState<InboxState>({ kind: "loading" });

  const load = useCallback(async () => {
    const profileKey = localProfileKey(prefs);
    try {
      const db = await openAlgorithmDatabase();
      const items = await readInboxItems(db, profileKey);
      if (localProfileKey(prefs) !== profileKey) return;
      setState({ kind: "ready", items });
    } catch {
      setState((current) => (current.kind === "ready" ? current : { kind: "error" }));
    }
  }, []);

  // A refresh trigger, not a load gate: rows already on screen stay while the
  // re-read runs (rule 10).
  useFocusEffect(
    useCallback(() => {
      void load();
      void refreshInboxUnread();
    }, [load]),
  );

  const markAll = async () => {
    try {
      const db = await openAlgorithmDatabase();
      await markAllInboxRead(db, localProfileKey(prefs), Date.now());
      await load();
      await refreshInboxUnread();
    } catch {
      // Unread stays unread; nothing to pretend about.
    }
  };

  const cupName = (cupId: string) =>
    cups.cups.find((cup) => cup.id === cupId)?.name ?? null;
  const night = feedModeAt(new Date()) === "night_snack";
  const allowed = new Set(allowedCategoriesAt(night));
  const hasUnread = state.kind === "ready" && state.items.some((item) => item.readAt === null);

  return (
    <>
      <Stack.Screen
        options={{
          title: t("inbox.title"),
          headerRight: hasUnread
            ? () => (
                <ThemedButton
                  label={t("inbox.markAllRead")}
                  onPress={() => void markAll()}
                  size="sm"
                  variant="ghost"
                />
              )
            : undefined,
        }}
      />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        data={state.kind === "ready" ? state.items : []}
        keyExtractor={(item) => item.postId}
        ListHeaderComponent={
          <ThemedText variant="bodySmall" tone="secondary">
            {t("inbox.subtitle")}
          </ThemedText>
        }
        ListEmptyComponent={
          state.kind === "loading" ? (
            <ThemedText variant="bodySmall" tone="secondary">
              {t("common.loading")}
            </ThemedText>
          ) : state.kind === "error" ? (
            <ThemedText variant="bodySmall" tone="error">
              {t("inbox.error")}
            </ThemedText>
          ) : (
            <View style={styles.empty}>
              <ThemedText variant="titleMedium">{t("inbox.empty.title")}</ThemedText>
              <ThemedText variant="bodySmall" tone="secondary">
                {t("inbox.empty.body")}
              </ThemedText>
            </View>
          )
        }
        renderItem={({ item }) => {
          const labels = [...new Set(item.matched.map((match) => match.label))].join("、");
          const cup = cupName(item.primaryCupId) ?? item.cupIds.map(cupName).find(Boolean) ?? "";
          // 宵夜模式 reaches the inbox too: the snapshot was taken in daylight,
          // but reading it at 1am is still reading it at 1am.
          const hiddenForNight = item.post !== null && !allowed.has(item.post.category);
          const unread = item.readAt === null;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[
                unread ? t("inbox.unreadDot") : null,
                t("inbox.because", { cup, labels }),
                hiddenForNight ? t("inbox.night") : item.post?.text,
              ]
                .filter(Boolean)
                .join("，")}
              onPress={() => router.push(`/inbox/${encodeURIComponent(item.postId)}`)}
            >
              <ThemedSurface variant="card" padded style={styles.row}>
                <View style={styles.rowHeader}>
                  {unread ? (
                    <View style={[styles.dot, { backgroundColor: theme.accent }]} />
                  ) : null}
                  <ThemedText variant="caption" tone="secondary" style={styles.fill} numberOfLines={1}>
                    {t("inbox.because", { cup, labels })}
                  </ThemedText>
                  <ThemedText variant="captionSmall" tone="tertiary">
                    {relativeTime(t, item.createdAt)}
                  </ThemedText>
                </View>
                {item.post === null ? (
                  <ThemedText variant="bodyMedium" tone="tertiary">
                    {t("inbox.unavailable.title")}
                  </ThemedText>
                ) : hiddenForNight ? (
                  <ThemedText variant="bodyMedium" tone="tertiary">
                    {t("inbox.night")}
                  </ThemedText>
                ) : (
                  <>
                    <ThemedText variant="bodyMedium" numberOfLines={3}>
                      {item.post.text}
                    </ThemedText>
                    <ThemedText variant="captionSmall" tone="tertiary">
                      {item.post.author.handle}
                    </ThemedText>
                  </>
                )}
              </ThemedSurface>
            </Pressable>
          );
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.sm,
    padding: Spacing.screenPadding,
  },
  empty: {
    gap: Spacing.xs,
    paddingTop: Spacing.lg,
  },
  row: {
    gap: Spacing.xs,
  },
  rowHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: Spacing.xs,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: Radius.full,
  },
  fill: {
    flex: 1,
  },
});
