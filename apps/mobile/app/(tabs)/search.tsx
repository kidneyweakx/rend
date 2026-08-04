import type { SearchResponse, TopicSummary } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PostCard } from '../../components/feed/PostCard';
import { TopicRow } from '../../components/feed/TopicRow';
import { ThemedInput, ThemedText } from '../../components/themed';
import {
  IconSize,
  Radius,
  Size,
  Spacing,
  Typography,
  tabBarBottomPad,
} from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchTopics, search } from '../../libs/api/xrend';
import { useI18n } from '../../libs/i18n';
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
  const { language, t } = useI18n();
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

      <ThemedInput
        containerStyle={styles.field}
        value={query}
        onChangeText={setQuery}
        placeholder={t('search.placeholder')}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        leading={<Ionicons name="search" size={IconSize.sm} color={theme.text.tertiary} />}
        trailing={
          query ? (
            <Pressable
              onPress={() => setQuery('')}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              style={styles.clear}>
              <Ionicons name="close-circle" size={IconSize.md} color={theme.text.tertiary} />
            </Pressable>
          ) : null
        }
      />

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: tabBarBottomPad(insets) + Spacing.xxl },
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
                <TopicRow key={topic.name} topic={topic} />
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

            {/* D1 searches every body in its bounded hot window. Saying where
                that window begins is the difference between "nothing matched"
                and "nothing matched in what we actually retain here". */}
            <ThemedText variant="captionSmall" tone="tertiary">
              {results.coveredSince === null
                ? t('search.coverage.empty')
                : t('search.coverage.since', {
                    date: new Date(results.coveredSince).toLocaleDateString(
                      language === 'zh-Hant' ? 'zh-TW' : 'en-US'
                    ),
                  })}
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

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    paddingHorizontal: Spacing.screenPadding,
    paddingVertical: Spacing.sm,
  },
  field: {
    marginHorizontal: Spacing.screenPadding,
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
});
