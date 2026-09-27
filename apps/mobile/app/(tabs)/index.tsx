import type { Post } from "@repo/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback } from "react";
import { FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CupSwitcher } from "../../components/cups/CupSwitcher";
import { CapybaraLock } from "../../components/feed/CapybaraLock";
import {
  FeedEmpty,
  FeedEnd,
  FeedError,
  FeedLoading,
  FeedModelFallback,
  FeedStale,
  FeedThin,
} from "../../components/feed/FeedStates";
import { NightSnackBanner } from "../../components/feed/NightSnackBanner";
import { PostCard } from "../../components/feed/PostCard";
import { usePostFeedback } from "../../components/feed/PostFeedbackSheet";
import { InboxBell } from "../../components/inbox/InboxBell";
import { ThemedText } from "../../components/themed";
import { Spacing, tabBarBottomPad } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { useCanWrite } from "../../libs/auth/use-can-write";
import { useCups } from "../../libs/cups";
import { useFeed } from "../../libs/feed/use-feed";
import { useGrindLock } from "../../libs/feed/use-grind-lock";
import { useShowOriginals } from "../../libs/prefs";
import { useT } from "../../libs/i18n";

export default function FeedScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [showOriginals] = useShowOriginals();
  const { requireAccount } = useCanWrite();
  const {
    state,
    refresh,
    loadMore,
    applyPost,
    removePost,
    removeAuthor,
    hidePosts,
  } = useFeed();
  const { selectCup, state: cupsState } = useCups();
  const grind = useGrindLock();
  const feedback = usePostFeedback({
    hidePosts,
    onRecipeChanged: () => void refresh(),
  });

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const selectActiveCup = useCallback(
    (cupId: string) => {
      if (!selectCup(cupId)) return;
      // `useFeed` detects the persisted cup snapshot change and performs a
      // local-only read. This is intentionally not `refresh(true)`.
      void refresh();
    },
    [refresh, selectCup],
  );

  const renderItem = useCallback(
    ({ item }: { item: Post }) => (
      <PostCard
        post={item}
        alwaysShowOriginal={showOriginals}
        onChanged={applyPost}
        onRemoved={removePost}
        onAuthorBlocked={removeAuthor}
        onFeedback={feedback.open}
      />
    ),
    [applyPost, feedback.open, removeAuthor, removePost, showOriginals],
  );

  const filteredByCup =
    state.diagnostics?.dropped.some((drop) =>
      [
        "author_avoid",
        "source_avoid",
        "keyword_avoid",
        "semantic_avoid",
        "explore_at_zero",
      ].includes(drop.reason),
    ) ?? false;
  const body =
    state.status === "cold" ? (
      <FeedLoading />
    ) : state.status === "error" ? (
      <FeedError
        code={state.error ?? "unknown"}
        onRetry={() => void refresh(true)}
      />
    ) : state.posts.length > 0 ? null : state.nextCursor !== null ? (
      <FeedLoading />
    ) : (
      <FeedEmpty
        filtered={filteredByCup}
        onAdjust={() => router.push("/(tabs)/cups")}
        onCompose={() => {
          if (!requireAccount()) return;
          router.push("/compose");
        }}
        onMenu={() => router.push("/source/menu")}
      />
    );

  const fallbackReason =
    state.diagnostics?.fallback.kind === "rules"
      ? state.diagnostics.fallback.reason
      : null;
  const contentPadding = tabBarBottomPad(insets) + Spacing.xxl;
  const stale = state.error !== null && state.posts.length > 0;
  // Fewer than a page left, nothing more locally, and the cup's own filters
  // are why. A thin feed for any other reason is just a quiet day.
  const thin =
    filteredByCup &&
    state.posts.length > 0 &&
    state.posts.length < 20 &&
    state.nextCursor === null;

  return (
    <View
      style={[
        styles.screen,
        { backgroundColor: theme.background.primary, paddingTop: insets.top },
      ]}
    >
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <ThemedText variant="headlineLarge">xrend</ThemedText>
          <ThemedText variant="caption" tone="tertiary" style={styles.brandFill}>
            {t("tab.feed")}
          </ThemedText>
          <InboxBell />
        </View>
        <CupSwitcher
          activeCupId={cupsState.activeCupId}
          cups={cupsState.cups}
          onSelect={selectActiveCup}
        />
      </View>

      <FlatList
        data={body ? [] : state.posts}
        keyExtractor={(post) => post.id}
        renderItem={renderItem}
        onScroll={grind.onScrollTick}
        scrollEventThrottle={64}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.6}
        refreshControl={
          <RefreshControl
            refreshing={state.refreshing}
            onRefresh={() => void refresh(true)}
            tintColor={theme.text.tertiary}
          />
        }
        ListHeaderComponent={
          <View style={styles.listHeader}>
            {stale ? <FeedStale onRetry={() => void refresh(true)} /> : null}
            {fallbackReason ? <FeedModelFallback reason={fallbackReason} /> : null}
            {thin ? (
              <FeedThin
                onAdjust={() => router.push("/(tabs)/cups")}
                onMenu={() => router.push("/source/menu")}
              />
            ) : null}
            {state.mode === "night_snack" ? <NightSnackBanner /> : null}
          </View>
        }
        ListEmptyComponent={body}
        ListFooterComponent={
          !body && state.nextCursor === null && state.posts.length > 0 ? (
            <FeedEnd />
          ) : null
        }
        contentContainerStyle={[
          styles.content,
          { paddingBottom: contentPadding },
        ]}
      />

      {feedback.sheet}

      {grind.unlockAt !== null ? (
        <CapybaraLock unlockAt={grind.unlockAt} onDismiss={grind.dismiss} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    gap: Spacing.sm,
    paddingVertical: Spacing.sm,
  },
  brandRow: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: Spacing.xs,
    paddingHorizontal: Spacing.screenPadding,
  },
  brandFill: {
    flex: 1,
  },
  listHeader: {
    gap: Spacing.xs,
  },
  content: {
    gap: Spacing.md,
    paddingHorizontal: Spacing.screenPadding,
    paddingTop: Spacing.md,
  },
});
