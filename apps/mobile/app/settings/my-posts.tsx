import type { Post } from '@repo/core';
import { Stack } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PostCard } from '../../components/feed/PostCard';
import { ThemedButton, ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchMyPosts } from '../../libs/api/xrend';
import { useT, type TranslationKey } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';

/**
 * Everything you have written.
 *
 * Without this screen a post is only reachable while the ranker happens to
 * choose it, which means 「刪掉自己的貼文」 quietly depends on luck. Ordering is
 * newest-first and nothing else — no ranking, because this is a record rather
 * than a feed, and posts hidden by reports are here too, marked as such.
 *
 * One state object rather than four setters (rule 9), and no MMKV cache: this is
 * a settings sub-screen nobody reaches twice in a row, so the first load really
 * is cold and saying so is honest.
 */
interface ScreenState {
  /** `null` until the first page resolves — genuinely nothing known yet. */
  posts: Post[] | null;
  nextCursor: string | null;
  loadingMore: boolean;
  error: ApiErrorCode | null;
}

const INITIAL: ScreenState = { posts: null, nextCursor: null, loadingMore: false, error: null };

export default function MyPostsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [showOriginals] = useShowOriginals();
  const [state, setState] = useState<ScreenState>(INITIAL);

  // Guards the end-reached handler, which FlatList fires more than once per
  // scroll. A ref because it must not re-render anything.
  const loading = useRef(false);

  const load = useCallback(async (cursor: string | null, signal?: AbortSignal) => {
    if (loading.current) return;
    loading.current = true;
    if (cursor) setState((current) => ({ ...current, loadingMore: true }));

    try {
      const page = await fetchMyPosts({ cursor, signal });
      setState((current) => ({
        // Appending only when paging keeps a re-entrant first load from
        // duplicating the first page.
        posts: cursor ? [...(current.posts ?? []), ...page.posts] : page.posts,
        nextCursor: page.nextCursor,
        loadingMore: false,
        error: null,
      }));
    } catch (caught) {
      if (signal?.aborted) return;
      setState((current) => ({
        ...current,
        loadingMore: false,
        error: caught instanceof ApiError ? caught.code : 'unknown',
      }));
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(null, controller.signal);
    return () => controller.abort();
  }, [load]);

  const applyPost = useCallback((updated: Post) => {
    setState((current) => ({
      ...current,
      posts: current.posts?.map((post) => (post.id === updated.id ? updated : post)) ?? null,
    }));
  }, []);

  const removePost = useCallback((postId: string) => {
    setState((current) => ({
      ...current,
      posts: current.posts?.filter((post) => post.id !== postId) ?? null,
    }));
  }, []);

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

  // Three real states and no fourth invented one: nothing known yet, an error we
  // can name, or the actual list.
  const placeholder =
    state.error !== null ? (
      <View style={styles.placeholder}>
        <ThemedText variant="bodyMedium" tone="error">
          {t(`error.${state.error}` as TranslationKey)}
        </ThemedText>
        <ThemedButton
          variant="secondary"
          label={t('common.retry')}
          onPress={() => void load(null)}
        />
      </View>
    ) : state.posts === null ? (
      <View style={styles.placeholder}>
        <ThemedText variant="bodyMedium" tone="secondary">
          {t('common.loading')}
        </ThemedText>
      </View>
    ) : state.posts.length === 0 ? (
      <View style={styles.placeholder}>
        <ThemedText variant="titleLarge">{t('myPosts.empty.title')}</ThemedText>
        <ThemedText variant="bodyMedium" tone="secondary">
          {t('myPosts.empty.body')}
        </ThemedText>
      </View>
    ) : null;

  return (
    <>
      <Stack.Screen options={{ title: t('myPosts.title'), headerBackTitle: t('common.back') }} />
      <FlatList
        data={placeholder ? [] : (state.posts ?? [])}
        keyExtractor={(post) => post.id}
        renderItem={renderItem}
        onEndReached={() => {
          if (state.nextCursor) void load(state.nextCursor);
        }}
        onEndReachedThreshold={0.6}
        ListEmptyComponent={placeholder}
        ListFooterComponent={
          state.loadingMore ? (
            <ThemedText variant="captionSmall" tone="tertiary" style={styles.footer}>
              {t('common.loading')}
            </ThemedText>
          ) : null
        }
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.md,
    padding: Spacing.screenPadding,
  },
  placeholder: {
    gap: Spacing.sm,
    paddingTop: Spacing.xxl,
    alignItems: 'center',
  },
  footer: {
    textAlign: 'center',
    paddingVertical: Spacing.md,
  },
});
