import type { Post } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CapybaraLock } from '../../components/feed/CapybaraLock';
import { FeedEmpty, FeedEnd, FeedError, FeedLoading } from '../../components/feed/FeedStates';
import { NightSnackBanner } from '../../components/feed/NightSnackBanner';
import { PostCard } from '../../components/feed/PostCard';
import { ThemedIconButton, ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useFeed } from '../../libs/feed/use-feed';
import { useGrindLock } from '../../libs/feed/use-grind-lock';
import { useT } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';

export default function FeedScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [showOriginals] = useShowOriginals();
  const { state, refresh, loadMore, applyPost, removePost } = useFeed();
  const grind = useGrindLock();

  const openCompose = useCallback(() => router.push('/compose'), [router]);

  // A refresh trigger, not a load trigger: `refresh()` without `force` is a
  // no-op inside the cooldown, so switching tabs never re-runs the skeleton
  // dance. Posting calls `invalidateFeed()`, which is what makes the new post
  // show up immediately (rule 10).
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh])
  );

  const renderItem = useCallback(
    ({ item }: { item: Post }) => (
      <PostCard
        post={item}
        alwaysShowOriginal={showOriginals}
        onChanged={applyPost}
        onRemoved={removePost}
      />
    ),
    [applyPost, removePost, showOriginals]
  );

  // `status === 'cold'` is the only path to a skeleton — it means nothing has
  // ever been cached on this device. A warm start renders posts on frame 1.
  //
  // An empty page with a cursor still to follow is *not* an empty feed: night
  // mode filters most of a window out, and `useFeed` is already walking to the
  // next one. Saying "nobody has posted" there would be a claim we cannot make.
  const body =
    state.status === 'cold' ? (
      <FeedLoading />
    ) : state.status === 'error' ? (
      <FeedError code={state.error ?? 'unknown'} onRetry={() => void refresh(true)} />
    ) : state.posts.length > 0 ? null : state.nextCursor !== null ? (
      <FeedLoading />
    ) : (
      <FeedEmpty onCompose={openCompose} />
    );

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary, paddingTop: insets.top }]}>
      <View style={styles.header}>
        <ThemedText variant="headlineLarge">{t('feed.title')}</ThemedText>
        <ThemedIconButton
          accessibilityLabel={t('compose.title')}
          variant="accent"
          onPress={openCompose}
          icon={(color, size) => <Ionicons name="add" size={size} color={color} />}
        />
      </View>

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
        ListHeaderComponent={state.mode === 'night_snack' ? <NightSnackBanner /> : null}
        ListHeaderComponentStyle={styles.banner}
        ListEmptyComponent={body}
        ListFooterComponent={
          !body && state.nextCursor === null && state.posts.length > 0 ? <FeedEnd /> : null
        }
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xxl },
        ]}
      />

      {grind.locked ? (
        <CapybaraLock dismissible={grind.dismissible} onDismiss={grind.dismiss} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.screenPadding,
    paddingVertical: Spacing.sm,
  },
  content: {
    gap: Spacing.md,
    paddingHorizontal: Spacing.screenPadding,
  },
  banner: {
    marginBottom: Spacing.xxs,
  },
});
