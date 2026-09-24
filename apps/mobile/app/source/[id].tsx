import {
  formatSource,
  parseSourceId,
  type Post,
  type SourcePostsResponse,
} from '@repo/core';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PostCard } from '../../components/feed/PostCard';
import { deviceSourceStatus } from '../../components/sources/SourceRow';
import { ThemedButton, ThemedSurface, ThemedText } from '../../components/themed';
import { Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { localProfileKey, openAlgorithmDatabase } from '../../libs/algorithm';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import {
  fetchSourcePosts,
  subscribeToSource,
  unsubscribeFromSource,
} from '../../libs/api/xrend';
import { useSession } from '../../libs/auth/use-session';
import {
  addDeviceSourceSync,
  onDeviceFetch,
  readDeviceSourcePosts,
  syncDeviceSources,
  useDeviceSourceStates,
  useDeviceSources,
  type DeviceSource,
} from '../../libs/fediverse';
import { invalidateFeed } from '../../libs/feed/use-feed';
import { relativeTime } from '../../libs/format';
import { useT } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';
import { prefs } from '../../libs/storage';

/**
 * One 聯邦來源.
 *
 * Two kinds of source share this route, and they are different enough that
 * the screen branches rather than pretending otherwise:
 *
 *   on this phone  the posts are whatever this phone's reservoir still holds
 *                  from it — there is no server copy to page through, and the
 *                  screen says so rather than implying an archive.
 *   with xrend     the server's list for it, chronological and paged, exactly
 *                  as before.
 *
 * Chronological rather than ranked either way: this is a thing somebody asked
 * for by name, and reordering it would be answering a different question.
 */
export default function SourceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { sources } = useDeviceSources();
  const device = sources.find((entry) => entry.id === id) ?? null;

  return device ? <DeviceSourceScreen source={device} /> : <ServerSourceScreen id={id ?? ''} />;
}

function DeviceSourceScreen({ source }: { source: DeviceSource }) {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [showOriginals] = useShowOriginals();
  const session = useSession();
  const { remove } = useDeviceSources();
  const states = useDeviceSourceStates();
  const state = states === null ? null : states.get(source.id);

  const [posts, setPosts] = useState<Post[] | null>(null);
  const [busy, setBusy] = useState(false);
  const label = formatSource(source.source);

  const load = useCallback(() => {
    void openAlgorithmDatabase()
      .then((db) => readDeviceSourcePosts(db, localProfileKey(prefs), source))
      .then(setPosts)
      .catch(() => setPosts([]));
  }, [source]);

  useEffect(() => {
    load();
    return onDeviceFetch(load);
  }, [load]);

  const fetchNow = async () => {
    setBusy(true);
    try {
      await syncDeviceSources({ force: true });
      invalidateFeed();
    } finally {
      setBusy(false);
    }
  };

  const moveToServer = () => {
    Alert.alert(
      t('fediverse.detail.moveToServer.title'),
      t('fediverse.detail.moveToServer.body', { label }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('fediverse.detail.moveToServer'),
          onPress: () => {
            void (async () => {
              setBusy(true);
              try {
                // Server first: if it refuses, the phone's copy is still there.
                await subscribeToSource(source.source, source.category);
                await remove(source.id);
                invalidateFeed();
                router.back();
              } catch {
                Alert.alert(t('fediverse.detail.moveFailed'));
                setBusy(false);
              }
            })();
          },
        },
      ]
    );
  };

  const removeSource = async () => {
    await remove(source.id);
    router.back();
  };

  const status = deviceSourceStatus(state, t);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: label }} />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <ThemedSurface variant="sunken" padded style={styles.info}>
          <ThemedText variant="titleSmall">
            {t(`fediverse.detail.kind.${source.source.kind}`)} · {label}
          </ThemedText>
          <ThemedText variant="captionSmall" tone="secondary">
            {t('fediverse.detail.where.device')}
          </ThemedText>
          <ThemedText variant="captionSmall" tone={status.tone}>
            {status.text}
          </ThemedText>
          {state?.lastOkAt ? (
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('fediverse.detail.lastOk', { time: relativeTime(t, state.lastOkAt) })}
            </ThemedText>
          ) : null}
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('sources.category', { category: t(`category.${source.category}`) })}
          </ThemedText>
        </ThemedSurface>

        <ThemedButton
          variant="secondary"
          label={busy ? t('fediverse.device.fetching') : t('fediverse.detail.fetchNow')}
          loading={busy}
          disabled={busy}
          onPress={() => void fetchNow()}
          fullWidth
        />
        {session ? (
          <ThemedButton
            variant="secondary"
            label={t('fediverse.detail.moveToServer')}
            disabled={busy}
            onPress={moveToServer}
            fullWidth
          />
        ) : null}
        <ThemedButton
          variant="destructive"
          label={t('fediverse.detail.remove')}
          disabled={busy}
          onPress={() => void removeSource()}
          fullWidth
        />

        <ThemedText variant="captionSmall" tone="tertiary">
          {t('fediverse.detail.localPosts')}
        </ThemedText>
        {posts === null ? (
          <ThemedText variant="bodyMedium" tone="tertiary">
            {t('common.loading')}
          </ThemedText>
        ) : posts.length === 0 ? (
          <ThemedText variant="bodyMedium" tone="secondary">
            {t('sources.detail.empty')}
          </ThemedText>
        ) : (
          <View style={styles.list}>
            {posts.map((post) => (
              <PostCard
                key={post.id}
                post={post}
                alwaysShowOriginal={showOriginals}
                onChanged={() => undefined}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function ServerSourceScreen({ id }: { id: string }) {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [showOriginals] = useShowOriginals();
  const session = useSession();

  const [data, setData] = useState<SourcePostsResponse | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState(false);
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

  const summary = data?.source ?? null;
  const subscribed = summary !== null && !summary.preset && summary.addedAt !== null;

  /** Phone first, then the server: if unsubscribing fails, it is on both, not neither. */
  const moveToDevice = async () => {
    const ref = parseSourceId(id);
    if (!ref || !summary) return;
    setBusy(true);
    const added = addDeviceSourceSync(prefs, localProfileKey(prefs), {
      source: ref,
      category: summary.category,
    });
    if (!added.ok && added.reason === 'full') {
      Alert.alert(t('fediverse.detail.moveFailed'));
      setBusy(false);
      return;
    }
    try {
      await unsubscribeFromSource(ref);
    } catch {
      // Still on the server too. Honest, and the next visit to settings shows it.
    }
    void syncDeviceSources().catch(() => undefined);
    invalidateFeed();
    router.back();
  };

  const unsubscribe = async () => {
    const ref = parseSourceId(id);
    if (!ref) return;
    setBusy(true);
    try {
      await unsubscribeFromSource(ref);
      router.back();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.code : 'unknown');
      setBusy(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: summary?.label ?? t('sources.title') }} />

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        {summary ? (
          <ThemedSurface variant="sunken" padded style={styles.info}>
            <ThemedText variant="titleSmall">
              {t(`fediverse.detail.kind.${summary.source.kind}`)} · {summary.label}
            </ThemedText>
            <ThemedText variant="captionSmall" tone="secondary">
              {t(summary.preset ? 'fediverse.detail.where.preset' : 'fediverse.detail.where.server')}
            </ThemedText>
            {summary.lastProblem ? (
              <ThemedText variant="captionSmall" tone="error">
                {t(`sources.problem.${summary.lastProblem}`)}
              </ThemedText>
            ) : null}
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('sources.category', { category: t(`category.${summary.category}`) })}
            </ThemedText>
          </ThemedSurface>
        ) : null}

        {subscribed && session ? (
          <>
            <ThemedButton
              variant="secondary"
              label={t('fediverse.detail.moveToDevice')}
              disabled={busy}
              onPress={() => void moveToDevice()}
              fullWidth
            />
            <ThemedButton
              variant="destructive"
              label={t('fediverse.detail.remove')}
              disabled={busy}
              onPress={() => void unsubscribe()}
              fullWidth
            />
          </>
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
  info: { gap: Spacing.xxs },
  state: { gap: Spacing.sm, alignItems: 'flex-start' },
  list: { gap: Spacing.sm },
});
