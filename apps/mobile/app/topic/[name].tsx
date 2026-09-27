import type { Post } from '@repo/core';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FeedEnd, FeedError, FeedLoading } from '../../components/feed/FeedStates';
import { PostCard } from '../../components/feed/PostCard';
import { ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchTopicFeed } from '../../libs/api/xrend';
import { useT } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';

/**
 * One topic's posts, newest first — the server's supply order, shown as is.
 * The server ranks nothing; ranking lives on the phone, in the cups' local
 * ranker, and this screen does not run it. No cache: unlike the home feed this
 * is not somewhere you land on launch, so a cold load here is genuinely cold
 * and the skeleton is honest.
 */
export default function TopicScreen() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const topic = typeof name === 'string' ? name : '';
  const t = useT();
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const [showOriginals] = useShowOriginals();

  const [posts, setPosts] = useState<Post[] | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(
    async (isRefresh: boolean) => {
      if (!topic) return;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;

      if (isRefresh) setRefreshing(true);
      setError(null);
      try {
        const response = await fetchTopicFeed(topic, { signal: controller.signal });
        if (!controller.signal.aborted) setPosts(response.posts);
      } catch (caught) {
        if (controller.signal.aborted) return;
        setError(caught instanceof ApiError ? caught.code : 'unknown');
      } finally {
        if (!controller.signal.aborted) setRefreshing(false);
      }
    },
    [topic]
  );

  useEffect(() => {
    void load(false);
    return () => inFlight.current?.abort();
  }, [load]);

  const applyPost = useCallback((updated: Post) => {
    setPosts((current) =>
      current ? current.map((post) => (post.id === updated.id ? updated : post)) : current
    );
  }, []);

  const body =
    posts === null && !error ? (
      <FeedLoading />
    ) : error ? (
      <FeedError code={error} onRetry={() => void load(true)} />
    ) : posts && posts.length === 0 ? (
      <View style={styles.empty}>
        <Text style={styles.emoji}>☁️</Text>
        <ThemedText variant="bodyMedium" tone="secondary" style={styles.centered}>
          {t('topic.screen.empty')}
        </ThemedText>
      </View>
    ) : null;

  return (
    <>
      <Stack.Screen options={{ title: `#${topic}`, headerBackTitle: t('common.back') }} />
      <FlatList
        style={{ backgroundColor: theme.background.primary }}
        data={body ? [] : (posts ?? [])}
        keyExtractor={(post) => post.id}
        renderItem={({ item }) => (
          <PostCard
            post={item}
            alwaysShowOriginal={showOriginals}
            onChanged={applyPost}
            onRemoved={(id) => setPosts((current) => current?.filter((p) => p.id !== id) ?? current)}
          />
        )}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(true)}
            tintColor={theme.text.tertiary}
          />
        }
        ListEmptyComponent={body}
        ListFooterComponent={!body && posts && posts.length > 0 ? <FeedEnd /> : null}
        contentContainerStyle={[styles.content, { paddingBottom: bottomPad(insets) }]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.md,
    padding: Spacing.screenPadding,
  },
  empty: {
    alignItems: 'center',
    gap: Spacing.sm,
    paddingVertical: Spacing.xxxl,
  },
  emoji: {
    fontSize: 48,
    lineHeight: 58,
  },
  centered: {
    textAlign: 'center',
  },
});
