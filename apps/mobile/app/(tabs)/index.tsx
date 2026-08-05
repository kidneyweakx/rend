import type { Post, TopicSummary } from "@repo/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CapybaraLock } from "../../components/feed/CapybaraLock";
import {
  FeedEmpty,
  FeedEnd,
  FeedError,
  FeedLoading,
} from "../../components/feed/FeedStates";
import { NightSnackBanner } from "../../components/feed/NightSnackBanner";
import { PostCard } from "../../components/feed/PostCard";
import {
  SegmentedTabs,
  type Segment,
} from "../../components/feed/SegmentedTabs";
import { TopicRow } from "../../components/feed/TopicRow";
import { Skeleton, ThemedText } from "../../components/themed";
import { Spacing, tabBarBottomPad } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { ApiError, type ApiErrorCode } from "../../libs/api/client";
import { fetchTopics } from "../../libs/api/xrend";
import { useCanWrite } from "../../libs/auth/use-can-write";
import { useFeed } from "../../libs/feed/use-feed";
import { useGrindLock } from "../../libs/feed/use-grind-lock";
import { useT } from "../../libs/i18n";
import { useShowOriginals } from "../../libs/prefs";

export default function FeedScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { width } = useWindowDimensions();
  const [showOriginals] = useShowOriginals();
  const { requireAccount } = useCanWrite();
  const { state, refresh, loadMore, applyPost, removePost, removeAuthor } =
    useFeed();
  const grind = useGrindLock();

  // The pager's offset lives on the UI thread — the underline reads it there
  // every frame. Only the settled page is React state, because that is the only
  // part of it that changes what renders (rule 9).
  const scrollX = useSharedValue(0);
  const pagerRef = useRef<ScrollView>(null);
  const [page, setPage] = useState(0);

  const onPagerScroll = useAnimatedScrollHandler((event) => {
    scrollX.value = event.contentOffset.x;
  });

  const goToPage = useCallback(
    (index: number) => {
      pagerRef.current?.scrollTo({ x: index * width, animated: true });
      setPage(index);
    },
    [width],
  );

  // A refresh trigger, not a load trigger: `refresh()` without `force` is a
  // no-op inside the cooldown, so switching tabs never re-runs the skeleton
  // dance. Posting calls `invalidateFeed()`, which is what makes the new post
  // show up immediately (rule 10).
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const renderItem = useCallback(
    ({ item }: { item: Post }) => (
      <PostCard
        post={item}
        alwaysShowOriginal={showOriginals}
        onChanged={applyPost}
        onRemoved={removePost}
        onAuthorBlocked={removeAuthor}
      />
    ),
    [applyPost, removePost, showOriginals],
  );

  // `status === 'cold'` is the only path to a skeleton — it means nothing has
  // ever been cached on this device. A warm start renders posts on frame 1.
  //
  // An empty page with a cursor still to follow is *not* an empty feed: night
  // mode filters most of a window out, and `useFeed` is already walking to the
  // next one. Saying "nobody has posted" there would be a claim we cannot make.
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
        onCompose={() => {
          if (!requireAccount()) return;
          router.push("/compose");
        }}
      />
    );

  const segments: Segment[] = [
    { key: "all", label: t("feed.segment.all") },
    { key: "topics", label: t("feed.segment.topics") },
  ];

  const contentPadding = tabBarBottomPad(insets) + Spacing.xxl;

  return (
    <View
      style={[
        styles.screen,
        { backgroundColor: theme.background.primary, paddingTop: insets.top },
      ]}
    >
      <View style={styles.header}>
        <ThemedText variant="headlineLarge">xrend</ThemedText>
      </View>

      <SegmentedTabs
        segments={segments}
        scrollX={scrollX}
        pageWidth={width}
        activeIndex={page}
        onSelect={goToPage}
      />

      <Animated.ScrollView
        ref={pagerRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={onPagerScroll}
        scrollEventThrottle={16}
        onMomentumScrollEnd={(event) => {
          const settled = Math.round(event.nativeEvent.contentOffset.x / width);
          setPage((current) => (current === settled ? current : settled));
        }}
        style={styles.pager}
      >
        <View style={{ width }}>
          <FlatList
            data={body ? [] : state.posts}
            keyExtractor={(post) => post.id}
            renderItem={renderItem}
            onScroll={grind.onScrollTick}
            // 16/s is plenty to accumulate scrolling time and keeps the JS thread free.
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
              state.mode === "night_snack" ? <NightSnackBanner /> : null
            }
            ListHeaderComponentStyle={styles.banner}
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
        </View>

        <View style={{ width }}>
          <TopicDirectory bottomPadding={contentPadding} />
        </View>
      </Animated.ScrollView>

      {grind.unlockAt !== null ? (
        <CapybaraLock unlockAt={grind.unlockAt} onDismiss={grind.dismiss} />
      ) : null}
    </View>
  );
}

/**
 * The topic directory, as the feed's second page.
 *
 * Same list the search screen shows when its box is empty, and the same
 * ordering: softest first. There is no cache behind it, so the skeleton here is
 * an honest cold load rather than the rule 10 anti-pattern.
 */
function TopicDirectory({ bottomPadding }: { bottomPadding: number }) {
  const t = useT();
  const [topics, setTopics] = useState<TopicSummary[] | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchTopics(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setTopics(response.topics);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof ApiError ? caught.code : "unknown");
      });
    return () => controller.abort();
  }, [attempt]);

  return (
    <FlatList
      data={topics ?? []}
      keyExtractor={(topic) => topic.name}
      renderItem={({ item }) => <TopicRow topic={item} />}
      ListHeaderComponent={
        <View style={styles.directoryHeader}>
          <ThemedText variant="titleSmall" tone="tertiary">
            {t("topic.directory.title")}
          </ThemedText>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t("topic.directory.help")}
          </ThemedText>
        </View>
      }
      ListEmptyComponent={
        error ? (
          <FeedError code={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : topics === null ? (
          <View style={styles.directoryLoading}>
            <Skeleton width="60%" height={18} />
            <Skeleton width="45%" height={18} />
            <Skeleton width="52%" height={18} />
          </View>
        ) : (
          <ThemedText variant="bodyMedium" tone="secondary">
            {t("topic.directory.empty")}
          </ThemedText>
        )
      }
      contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]}
    />
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    paddingHorizontal: Spacing.screenPadding,
    paddingVertical: Spacing.sm,
  },
  pager: {
    flex: 1,
  },
  content: {
    gap: Spacing.md,
    paddingHorizontal: Spacing.screenPadding,
    paddingTop: Spacing.md,
  },
  banner: {
    marginBottom: Spacing.xxs,
  },
  directoryHeader: {
    gap: Spacing.xxs,
  },
  directoryLoading: {
    gap: Spacing.sm,
  },
});
