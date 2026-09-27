import {
  menuItemFor,
  normalizeTarget,
  resolveSourceInput,
  TOPPING_TARGET_MAX_GRAPHEMES,
  type Post,
  type PostCategory,
  type SearchResponse,
  type SourceRef,
  type TopicSummary,
} from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MiniCup, ToppingIcon } from '../../components/cups/art/Glyphs';
import { teaPalette } from '../../components/cups/art/palette';
import { PostCard } from '../../components/feed/PostCard';
import { TopicRow } from '../../components/feed/TopicRow';
import { MenuItemRow } from '../../components/sources/MenuItemRow';
import { TasteSheet } from '../../components/sources/TasteSheet';
import { ThemedIconButton, ThemedInput, ThemedSurface, ThemedText } from '../../components/themed';
import {
  IconSize,
  Radius,
  Size,
  Spacing,
  tabBarBottomPad,
} from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { localProfileKey } from '../../libs/algorithm';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { search } from '../../libs/api/xrend';
import { useAvoidRules, useCups } from '../../libs/cups';
import { useDeviceSources } from '../../libs/fediverse';
import { addSourceTopping, isOnDeviceList, type CupToppingResult } from '../../libs/fediverse/order';
import { violentModeOn } from '../../libs/feed/use-feed';
import { useI18n, type TranslationKey } from '../../libs/i18n';
import { useShowOriginals } from '../../libs/prefs';
import { localTopicDirectory, searchLocally, type LocalResults } from '../../libs/search/local';
import { prefs } from '../../libs/storage';

/** Local search is cheap but not free: SQLite, off the keystroke itself. */
const LOCAL_DEBOUNCE_MS = 150;

type Remote =
  | { status: 'idle' }
  | { status: 'loading'; query: string }
  | { status: 'ready'; query: string; response: SearchResponse }
  | { status: 'error'; query: string; code: ApiErrorCode };

type RemoteAction =
  | { type: 'start'; query: string }
  | { type: 'done'; query: string; response: SearchResponse }
  | { type: 'fail'; query: string; code: ApiErrorCode }
  | { type: 'patch'; post: Post }
  | { type: 'remove'; id: string }
  | { type: 'reset' };

function remoteReducer(state: Remote, action: RemoteAction): Remote {
  switch (action.type) {
    case 'start':
      return { status: 'loading', query: action.query };
    case 'done':
      return state.status === 'loading' && state.query === action.query
        ? { status: 'ready', query: action.query, response: action.response }
        : state;
    case 'fail':
      return state.status === 'loading' && state.query === action.query
        ? { status: 'error', query: action.query, code: action.code }
        : state;
    case 'patch':
      return state.status === 'ready'
        ? {
            ...state,
            response: {
              ...state.response,
              posts: state.response.posts.map((post) => (post.id === action.post.id ? action.post : post)),
            },
          }
        : state;
    case 'remove':
      return state.status === 'ready'
        ? {
            ...state,
            response: { ...state.response, posts: state.response.posts.filter((post) => post.id !== action.id) },
          }
        : state;
    case 'reset':
      return { status: 'idle' };
  }
}

type Ordering = { source: SourceRef; category: PostCategory | null; displayName?: string | null };

function localId(prefix: string): string {
  const randomUUID = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.();
  return `${prefix}_${randomUUID?.replace(/-/g, '') ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
}

/**
 * 找找看 — local first, the server only when asked (spec §10.2).
 *
 * Typing searches what is already on this phone: the reservoir, the device
 * source list, the menu, the last topic directory. Zero requests per
 * keystroke. Pressing search is the one moment the server is asked, for the
 * posts this phone cannot have — anything older than its 48-hour window.
 *
 * Results use the four product words (人物／話題／頻道／貼文). A pasted
 * `@user@host`, `#tag@host` or profile URL becomes a card that can be tasted
 * and ordered right here; a bare hostname opens that branch.
 */
export default function SearchScreen() {
  const { language, t } = useI18n();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme, isDark } = useTheme();
  const palette = useMemo(() => teaPalette(theme, isDark), [theme, isDark]);
  const [showOriginals] = useShowOriginals();
  const { avoids } = useAvoidRules();
  const { sources: deviceSources } = useDeviceSources();
  const { activeCup, save, state: cupsState } = useCups();

  const [query, setQuery] = useState('');
  const [directory, setDirectory] = useState<TopicSummary[] | null>(null);
  const [local, setLocal] = useState<LocalResults | null>(null);
  const [remote, dispatch] = useReducer(remoteReducer, { status: 'idle' });
  const [ordering, setOrdering] = useState<Ordering | null>(null);
  const [toppingNotice, setToppingNotice] = useState<{ key: string; result: CupToppingResult } | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  const trimmed = query.trim();
  const resolved = useMemo(() => resolveSourceInput(trimmed), [trimmed]);

  // The directory is this phone's own: zero requests to open the tab.
  useEffect(() => {
    let cancelled = false;
    const profileKey = localProfileKey(prefs);
    void localTopicDirectory({ profileKey, avoids, violentMode: violentModeOn(profileKey) })
      .then((topics) => {
        if (!cancelled) setDirectory(topics);
      })
      .catch(() => {
        if (!cancelled) setDirectory([]);
      });
    return () => {
      cancelled = true;
    };
  }, [avoids]);

  // As-you-type: this phone only.
  useEffect(() => {
    if (!trimmed) {
      setLocal(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const profileKey = localProfileKey(prefs);
      void searchLocally(trimmed, {
        profileKey,
        avoids,
        violentMode: violentModeOn(profileKey),
        deviceSources,
        knownTopics: directory?.map((topic) => topic.name) ?? [],
      }).then((results) => {
        if (!cancelled) setLocal(results);
      });
    }, LOCAL_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [avoids, deviceSources, directory, trimmed]);

  // A new query makes the last server answer about something else.
  useEffect(() => {
    inFlight.current?.abort();
    dispatch({ type: 'reset' });
  }, [trimmed]);

  const submit = () => {
    if (!trimmed) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    dispatch({ type: 'start', query: trimmed });
    search(trimmed, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) dispatch({ type: 'done', query: trimmed, response });
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        dispatch({ type: 'fail', query: trimmed, code: caught instanceof ApiError ? caught.code : 'unknown' });
      });
  };

  const addTopping = (key: string, topping: Parameters<typeof addSourceTopping>[2]) => {
    if (!activeCup) return;
    setToppingNotice({ key, result: addSourceTopping(cupsState, activeCup.id, topping, save) });
  };

  const addTopicTopping = (name: string) =>
    addTopping(`topic:${name}`, {
      id: localId('topping'),
      kind: 'semantic',
      label: Array.from(`#${name}`).slice(0, 24).join(''),
      strength: 'normal',
      target: name,
      createdBy: 'user',
    });

  const freeTarget = trimmed.replace(/^#/, '');
  const freeToppingOk =
    !resolved &&
    normalizeTarget(freeTarget).length > 0 &&
    Array.from(freeTarget).length <= TOPPING_TARGET_MAX_GRAPHEMES;

  const localPostIds = new Set(local?.posts.map((post) => post.id) ?? []);
  const serverPosts =
    remote.status === 'ready' ? remote.response.posts.filter((post) => !localPostIds.has(post.id)) : [];
  const serverTopics =
    remote.status === 'ready'
      ? remote.response.topics.map((topic) => topic.name).filter((name) => !local?.topics.includes(name))
      : [];
  const topics = [...(local?.topics ?? []), ...serverTopics];

  const removePost = (id: string) => {
    setLocal((current) => (current ? { ...current, posts: current.posts.filter((post) => post.id !== id) } : current));
  };
  const replacePost = (updated: Post) => {
    setLocal((current) =>
      current
        ? { ...current, posts: current.posts.map((post) => (post.id === updated.id ? updated : post)) }
        : current
    );
  };

  const noticeFor = (key: string) =>
    toppingNotice?.key === key && activeCup
      ? t(`menu.taste.topping.${toppingNotice.result}` as TranslationKey, { cup: activeCup.name })
      : null;

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary, paddingTop: insets.top }]}>
      <View style={styles.header}>
        <ThemedText variant="headlineLarge">{t('search.title')}</ThemedText>
      </View>

      <ThemedInput
        containerStyle={styles.field}
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={submit}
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
        contentContainerStyle={[styles.content, { paddingBottom: tabBarBottomPad(insets) + Spacing.xxl }]}>
        {!trimmed ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('menu.entry.title')}
              accessibilityHint={t('menu.entry.body')}
              onPress={() => router.push('/source/menu')}>
              <ThemedSurface variant="card" style={styles.menuCard}>
                <MiniCup palette={palette} size={44} pearls={4} />
                <View style={styles.flex}>
                  <ThemedText variant="titleMedium">{t('menu.entry.title')}</ThemedText>
                  <ThemedText variant="captionSmall" tone="secondary">
                    {t('menu.entry.body')}
                  </ThemedText>
                </View>
                <Ionicons name="chevron-forward" size={IconSize.sm} color={theme.text.tertiary} />
              </ThemedSurface>
            </Pressable>

            {directory && directory.length > 0 ? (
              <View style={styles.section}>
                <ThemedText variant="titleSmall" tone="tertiary">
                  {t('topic.directory.title')}
                </ThemedText>
                <ThemedText variant="captionSmall" tone="tertiary">
                  {t('search.localTopics.help')}
                </ThemedText>
                <View style={styles.list}>
                  {directory.map((topic) => (
                    <TopicRow key={topic.name} topic={topic} />
                  ))}
                </View>
              </View>
            ) : null}

            <ThemedText variant="captionSmall" tone="tertiary">
              {t('search.hint')}
            </ThemedText>
          </>
        ) : (
          <>
            {resolved ? (
              <View style={styles.section}>
                <ThemedText variant="titleSmall" tone="tertiary">
                  {t('search.section.resolved')}
                </ThemedText>
                {resolved.kind === 'source' ? (
                  <MenuItemRow
                    source={resolved.source}
                    category={menuItemFor(resolved.source)?.category ?? null}
                    onList={isOnDeviceList(resolved.source)}
                    onPress={() =>
                      setOrdering({
                        source: resolved.source,
                        category: menuItemFor(resolved.source)?.category ?? null,
                      })
                    }
                  />
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => router.push(`/source/branch/${encodeURIComponent(resolved.host)}`)}
                    style={[styles.row, { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder }]}>
                    <Ionicons name="storefront-outline" size={IconSize.md} color={theme.accent} />
                    <ThemedText variant="titleSmall" style={styles.flex}>
                      {t('search.branch', { host: resolved.host })}
                    </ThemedText>
                    <Ionicons name="chevron-forward" size={IconSize.sm} color={theme.text.tertiary} />
                  </Pressable>
                )}
              </View>
            ) : null}

            {local && local.people.length > 0 ? (
              <View style={styles.section}>
                <ThemedText variant="titleSmall" tone="tertiary">
                  {t('search.section.people')}
                </ThemedText>
                {local.people.map((person) => (
                  <MenuItemRow
                    key={person.handle}
                    source={person.source}
                    category={person.category}
                    title={person.displayName ?? undefined}
                    detail={person.displayName ? person.handle : null}
                    onList={isOnDeviceList(person.source)}
                    onPress={() =>
                      setOrdering({ source: person.source, category: person.category, displayName: person.displayName })
                    }
                  />
                ))}
              </View>
            ) : null}

            {topics.length > 0 ? (
              <View style={styles.section}>
                <ThemedText variant="titleSmall" tone="tertiary">
                  {t('search.section.topics')}
                </ThemedText>
                {topics.map((name) => (
                  <View key={name} style={[styles.row, { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder }]}>
                    <Pressable
                      accessibilityRole="link"
                      accessibilityLabel={`#${name}`}
                      style={styles.flex}
                      onPress={() => router.push({ pathname: '/topic/[name]', params: { name } })}>
                      <ThemedText variant="titleSmall" tone="accent">
                        #{name}
                      </ThemedText>
                      {noticeFor(`topic:${name}`) ? (
                        <ThemedText variant="captionSmall" tone="secondary">
                          {noticeFor(`topic:${name}`)}
                        </ThemedText>
                      ) : null}
                    </Pressable>
                    {activeCup ? (
                      <ThemedIconButton
                        accessibilityLabel={t('menu.taste.topping', { cup: activeCup.name })}
                        icon={() => <ToppingIcon kind="semantic" size={20} palette={palette} />}
                        onPress={() => addTopicTopping(name)}
                      />
                    ) : null}
                  </View>
                ))}
              </View>
            ) : null}

            {local && local.channels.length > 0 ? (
              <View style={styles.section}>
                <ThemedText variant="titleSmall" tone="tertiary">
                  {t('search.section.channels')}
                </ThemedText>
                {local.channels.map((channel) => (
                  <MenuItemRow
                    key={`${channel.source.host}:${channel.source.tag}`}
                    source={channel.source}
                    category={channel.category}
                    onList={isOnDeviceList(channel.source)}
                    onPress={() => setOrdering({ source: channel.source, category: channel.category })}
                  />
                ))}
              </View>
            ) : null}

            {freeToppingOk && activeCup ? (
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  addTopping(`free:${freeTarget}`, {
                    id: localId('topping'),
                    kind: 'semantic',
                    label: Array.from(freeTarget).slice(0, 24).join(''),
                    strength: 'normal',
                    target: freeTarget,
                    createdBy: 'user',
                  })
                }
                style={[styles.row, { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder }]}>
                <ToppingIcon kind="semantic" size={22} palette={palette} />
                <View style={styles.flex}>
                  <ThemedText variant="titleSmall">
                    {t('search.asTopping', { text: freeTarget, cup: activeCup.name })}
                  </ThemedText>
                  <ThemedText variant="captionSmall" tone={noticeFor(`free:${freeTarget}`) ? 'secondary' : 'tertiary'}>
                    {noticeFor(`free:${freeTarget}`) ?? t('search.asTopping.help')}
                  </ThemedText>
                </View>
              </Pressable>
            ) : null}

            <View style={styles.section}>
              <ThemedText variant="titleSmall" tone="tertiary">
                {t('search.section.localPosts')}
              </ThemedText>
              {local === null ? (
                <ThemedText variant="bodySmall" tone="tertiary">
                  {t('common.loading')}
                </ThemedText>
              ) : local.posts.length === 0 ? (
                <ThemedText variant="bodySmall" tone="secondary">
                  {t('search.local.empty')}
                </ThemedText>
              ) : (
                local.posts.slice(0, 10).map((post) => (
                  <PostCard
                    key={post.id}
                    post={post}
                    alwaysShowOriginal={showOriginals}
                    onRemoved={removePost}
                    onChanged={replacePost}
                  />
                ))
              )}
            </View>

            {/* The one request on this screen, and only when asked for. */}
            <View style={styles.section}>
              <ThemedText variant="titleSmall" tone="tertiary">
                {t('search.section.serverPosts')}
              </ThemedText>
              {remote.status === 'idle' ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={submit}
                  style={[styles.row, { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder }]}>
                  <Ionicons name="cloud-outline" size={IconSize.md} color={theme.accent} />
                  <View style={styles.flex}>
                    <ThemedText variant="titleSmall">{t('search.remote.ask')}</ThemedText>
                    <ThemedText variant="captionSmall" tone="tertiary">
                      {t('search.remote.help')}
                    </ThemedText>
                  </View>
                </Pressable>
              ) : remote.status === 'loading' ? (
                <ThemedText variant="bodySmall" tone="tertiary">
                  {t('common.loading')}
                </ThemedText>
              ) : remote.status === 'error' ? (
                <ThemedText variant="bodySmall" tone="error">
                  {t(`error.${remote.code}`)}
                </ThemedText>
              ) : (
                <>
                  {serverPosts.length === 0 ? (
                    <ThemedText variant="bodySmall" tone="secondary">
                      {t('search.empty')}
                    </ThemedText>
                  ) : (
                    serverPosts.map((post) => (
                      <PostCard
                        key={post.id}
                        post={post}
                        alwaysShowOriginal={showOriginals}
                        onRemoved={(id) => dispatch({ type: 'remove', id })}
                        onChanged={(updated) => dispatch({ type: 'patch', post: updated })}
                      />
                    ))
                  )}
                  {/* D1 searches every body in its bounded hot window. Saying
                      where it begins is the difference between "nothing
                      matched" and "nothing matched in what is kept there". */}
                  <ThemedText variant="captionSmall" tone="tertiary">
                    {remote.response.coveredSince === null
                      ? t('search.coverage.empty')
                      : t('search.coverage.since', {
                          date: new Date(remote.response.coveredSince).toLocaleDateString(
                            language === 'zh-Hant' ? 'zh-TW' : 'en-US'
                          ),
                        })}
                  </ThemedText>
                </>
              )}
            </View>
          </>
        )}
      </ScrollView>

      {ordering ? (
        <TasteSheet
          source={ordering.source}
          category={ordering.category}
          displayName={ordering.displayName}
          onClose={() => setOrdering(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    paddingHorizontal: Spacing.screenPadding,
    paddingVertical: Spacing.sm,
  },
  field: { marginHorizontal: Spacing.screenPadding },
  clear: {
    alignItems: 'center',
    justifyContent: 'center',
    width: Size.minTouchTarget,
    height: Size.minTouchTarget,
  },
  content: { gap: Spacing.lg, padding: Spacing.screenPadding },
  section: { gap: Spacing.xs },
  list: { gap: Spacing.xs },
  flex: { flex: 1, gap: 2 },
  menuCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minHeight: Size.recommendedTouchTarget,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
