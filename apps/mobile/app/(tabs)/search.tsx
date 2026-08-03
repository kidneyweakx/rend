import type { SearchResponse, TopicSummary } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PostCard } from '../../components/feed/PostCard';
import { ThemedSurface, ThemedText } from '../../components/themed';
import {
  IconSize,
  Radius,
  Size,
  Spacing,
  Typography,
  bottomPad,
} from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchTopics, search } from '../../libs/api/xrend';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { useShowOriginals } from '../../libs/prefs';

const DEBOUNCE_MS = 300;

/**
 * Search, plus the topic directory when the box is empty.
 *
 * The directory is where a Threads-style trending list would sit, and behaves
 * like the opposite of one: topics are ordered by how calm they are, and the
 * header says so. Nothing here is ranked by post count or reactions.
 */
export default function SearchScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [showOriginals] = useShowOriginals();

  const [query, setQuery] = useState('');
  const [directory, setDirectory] = useState<TopicSummary[] | null>(null);
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  const trimmed = query.trim();

  useEffect(() => {
    const controller = new AbortController();
    fetchTopics(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setDirectory(response.topics);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!trimmed) {
      setResults(null);
      setError(null);
      return;
    }

    const timer = setTimeout(() => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;

      search(trimmed, controller.signal)
        .then((response) => {
          if (!controller.signal.aborted) {
            setResults(response);
            setError(null);
          }
        })
        .catch((caught: unknown) => {
          if (controller.signal.aborted) return;
          setError(caught instanceof ApiError ? caught.code : 'unknown');
        });
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      inFlight.current?.abort();
    };
  }, [trimmed]);

  const openTopic = useCallback(
    (topic: string) => {
      hapticsBridge.tap();
      router.push({ pathname: '/topic/[name]', params: { name: topic } });
    },
    [router]
  );

  const shownTopics = results?.topics ?? directory;

  return (
    <View
      style={[
        styles.screen,
        { backgroundColor: theme.background.primary, paddingTop: insets.top },
      ]}>
      <View style={styles.header}>
        <ThemedText variant="headlineLarge">{t('search.title')}</ThemedText>
      </View>

      <View
        style={[
          styles.field,
          { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder },
        ]}>
        <Ionicons name="search" size={IconSize.sm} color={theme.text.tertiary} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('search.placeholder')}
          placeholderTextColor={theme.text.tertiary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={[styles.input, { color: theme.text.primary }]}
        />
        {query ? (
          <Pressable
            onPress={() => setQuery('')}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            style={styles.clear}>
            <Ionicons name="close-circle" size={IconSize.md} color={theme.text.tertiary} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xxl },
        ]}>
        {error ? (
          <ThemedText variant="bodyMedium" tone="error">
            {t(`error.${error}`)}
          </ThemedText>
        ) : null}

        {shownTopics && shownTopics.length > 0 ? (
          <View style={styles.section}>
            <ThemedText variant="titleSmall" tone="tertiary">
              {trimmed ? t('search.section.topics') : t('topic.directory.title')}
            </ThemedText>
            {!trimmed ? (
              <ThemedText variant="captionSmall" tone="tertiary">
                {t('topic.directory.help')}
              </ThemedText>
            ) : null}
            <View style={styles.topics}>
              {shownTopics.map((topic) => (
                <TopicRow key={topic.name} topic={topic} onPress={() => openTopic(topic.name)} />
              ))}
            </View>
          </View>
        ) : null}

        {results ? (
          <View style={styles.section}>
            <ThemedText variant="titleSmall" tone="tertiary">
              {t('search.section.posts')}
            </ThemedText>

            {results.posts.length === 0 ? (
              <ThemedText variant="bodyMedium" tone="secondary">
                {t('search.empty')}
              </ThemedText>
            ) : (
              results.posts.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  alwaysShowOriginal={showOriginals}
                  onRemoved={(id) =>
                    setResults((current) =>
                      current ? { ...current, posts: current.posts.filter((p) => p.id !== id) } : current
                    )
                  }
                  onChanged={(updated) =>
                    setResults((current) =>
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
              ))
            )}

            {/* Search reads a bounded window. Saying so is the difference between
                "nothing matched" and "nothing matched in what we looked at". */}
            <ThemedText variant="captionSmall" tone="tertiary">
              {results.scanTruncated
                ? t('search.boundedMore', { count: results.scanned })
                : t('search.bounded', { count: results.scanned })}
            </ThemedText>
          </View>
        ) : !trimmed ? (
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('search.hint')}
          </ThemedText>
        ) : null}
      </ScrollView>
    </View>
  );
}

function TopicRow({ topic, onPress }: { topic: TopicSummary; onPress: () => void }) {
  const t = useT();
  const { theme } = useTheme();

  return (
    <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={`#${topic.name}`}>
      <ThemedSurface variant="card" style={styles.topicRow}>
        <View style={styles.topicText}>
          <ThemedText variant="titleMedium" tone="accent">
            #{topic.name}
          </ThemedText>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('topic.softness', { percent: Math.round(topic.softness * 100) })} ·{' '}
            {topic.sampled
              ? t('topic.postCount.sampled', { count: topic.postCount })
              : t('topic.postCount', { count: topic.postCount })}
          </ThemedText>
        </View>
        <Ionicons name="chevron-forward" size={IconSize.sm} color={theme.text.tertiary} />
      </ThemedSurface>
    </Pressable>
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
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginHorizontal: Spacing.screenPadding,
    minHeight: Size.minTouchTarget,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
    borderWidth: 1,
  },
  input: {
    ...Typography.bodyMedium,
    flex: 1,
    paddingVertical: Spacing.xs,
  },
  clear: {
    alignItems: 'center',
    justifyContent: 'center',
    width: Size.minTouchTarget,
    height: Size.minTouchTarget,
  },
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  section: {
    gap: Spacing.xs,
  },
  topics: {
    gap: Spacing.xs,
  },
  topicRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
  },
  topicText: {
    flex: 1,
    gap: 2,
  },
});
