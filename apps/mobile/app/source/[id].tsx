import type { SourcePostsResponse } from '@repo/core';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PostCard } from '../../components/feed/PostCard';
import { ThemedButton, ThemedText } from '../../components/themed';
import { Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchSourcePosts } from '../../libs/api/xrend';
import { useT } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';

/**
 * One 聯邦來源's posts, newest first.
 *
 * Chronological rather than ranked: this is a thing somebody asked for by name,
 * and reordering it would be answering a different question. The one rule that
 * still applies is 宵夜模式 — after 23:00 this is food only, and the banner
 * says so rather than letting the list look mysteriously short.
 */
export default function SourceScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [showOriginals] = useShowOriginals();

  const { id } = useLocalSearchParams<{ id: string }>();
  const [data, setData] = useState<SourcePostsResponse | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(
    (cursor: string | null) => {
      if (!id) return;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      if (cursor) setLoadingMore(true);

      fetchSourcePosts(id, { cursor, signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) return;
          setData((current) =>
            cursor && current
              ? { ...response, posts: [...current.posts, ...response.posts] }
              : response
          );
          setError(null);
          setLoadingMore(false);
        })
        .catch((caught: unknown) => {
          if (controller.signal.aborted) return;
          setError(caught instanceof ApiError ? caught.code : 'unknown');
          setLoadingMore(false);
        });
    },
    [id]
  );

  useEffect(() => {
    load(null);
    return () => inFlight.current?.abort();
  }, [load]);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: data?.source.label ?? t('sources.title') }} />

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        {data ? (
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('sources.detail.from', { label: data.source.label })}
          </ThemedText>
        ) : null}

        {/* Not a decoration: without it, a source that has plenty of posts looks
            broken for five hours every night. */}
        {data?.mode === 'night_snack' ? (
          <ThemedText variant="captionSmall" tone="secondary">
            {t('sources.detail.night')}
          </ThemedText>
        ) : null}

        {error ? (
          <View style={styles.state}>
            <ThemedText variant="bodyMedium" tone="error">
              {t(`error.${error}`)}
            </ThemedText>
            <ThemedButton
              variant="secondary"
              size="sm"
              label={t('common.retry')}
              onPress={() => load(null)}
            />
          </View>
        ) : data === null ? (
          <ThemedText variant="bodyMedium" tone="tertiary">
            {t('common.loading')}
          </ThemedText>
        ) : data.posts.length === 0 ? (
          <ThemedText variant="bodyMedium" tone="secondary">
            {data.source.lastProblem
              ? t(`sources.problem.${data.source.lastProblem}`)
              : t('sources.detail.empty')}
          </ThemedText>
        ) : (
          <View style={styles.list}>
            {data.posts.map((post) => (
              <PostCard
                key={post.id}
                post={post}
                alwaysShowOriginal={showOriginals}
                onRemoved={(removed) =>
                  setData((current) =>
                    current
                      ? { ...current, posts: current.posts.filter((p) => p.id !== removed) }
                      : current
                  )
                }
                onChanged={(updated) =>
                  setData((current) =>
                    current
                      ? {
                          ...current,
                          posts: current.posts.map((existing) =>
                            existing.id === updated.id ? updated : existing
                          ),
                        }
                      : current
                  )
                }
              />
            ))}

            {data.nextCursor ? (
              <ThemedButton
                variant="secondary"
                label={loadingMore ? t('common.loading') : t('directory.more')}
                disabled={loadingMore}
                onPress={() => load(data.nextCursor)}
                fullWidth
              />
            ) : null}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    gap: Spacing.md,
    padding: Spacing.screenPadding,
  },
  state: { gap: Spacing.sm, alignItems: 'flex-start' },
  list: { gap: Spacing.sm },
});
