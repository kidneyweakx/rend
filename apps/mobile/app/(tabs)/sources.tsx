import type { SourceSummary } from '@repo/core';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SourceRow } from '../../components/sources/SourceRow';
import { ThemedButton, ThemedText } from '../../components/themed';
import { Spacing, tabBarBottomPad } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchSubscriptions, unsubscribeFromSource } from '../../libs/api/xrend';
import { useSession } from '../../libs/auth/use-session';
import { useT } from '../../libs/i18n';

/** Long enough that flipping between tabs is free, short enough to feel live. */
const REFRESH_COOLDOWN_MS = 30_000;

/**
 * 訂閱 — the RSS-reader half of xrend.
 *
 * What you subscribe to is yours; what gets through is still xrend's call. Hot
 * posts are refused at the door, warm ones are cooled, and 宵夜模式 applies
 * inside a source's list too — otherwise 「我只是在看訂閱」 would be the hole
 * in the one rule the whole app is built around.
 *
 * The directory is one tap away and leads the empty state, because "which
 * server?" is the question nobody arrives with an answer to.
 */
export default function SourcesScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const session = useSession();

  const [sources, setSources] = useState<SourceSummary[] | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  // Not state: nothing renders differently because of it, and putting a
  // timestamp through setState would re-render the list on every tab visit.
  const lastLoadedAt = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(
    (force: boolean) => {
      if (!session) return;
      if (!force && Date.now() - lastLoadedAt.current < REFRESH_COOLDOWN_MS) return;

      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;

      // Deliberately no `setSources(null)` here. A silent refresh keeps the
      // rows on screen; clearing first would put a skeleton back every time
      // this tab regains focus, which is the exact 「切 tab 感覺很冷」 bug.
      fetchSubscriptions(controller.signal)
        .then((response) => {
          if (controller.signal.aborted) return;
          setSources(response.sources);
          setError(null);
          lastLoadedAt.current = Date.now();
        })
        .catch((caught: unknown) => {
          if (controller.signal.aborted) return;
          setError(caught instanceof ApiError ? caught.code : 'unknown');
        });
    },
    [session]
  );

  useFocusEffect(
    useCallback(() => {
      load(false);
      return () => inFlight.current?.abort();
    }, [load])
  );

  const remove = useCallback(async (source: SourceSummary) => {
    // Optimistic: unsubscribing is reversible and the row disappearing on tap
    // is the whole feedback. A failure puts it back.
    setSources((current) => current?.filter((entry) => entry.id !== source.id) ?? current);
    try {
      await unsubscribeFromSource(source.source);
    } catch {
      setSources((current) => (current ? [source, ...current] : current));
    }
  }, []);

  return (
    <View
      style={[styles.screen, { backgroundColor: theme.background.primary, paddingTop: insets.top }]}>
      <View style={styles.header}>
        <ThemedText variant="headlineLarge">{t('sources.title')}</ThemedText>
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('sources.subtitle')}
        </ThemedText>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: tabBarBottomPad(insets) + Spacing.xxl },
        ]}>
        <View style={styles.actions}>
          <View style={styles.action}>
            <ThemedButton
              label={t('sources.discover')}
              onPress={() => router.push('/source/discover')}
              fullWidth
            />
          </View>
          <View style={styles.action}>
            <ThemedButton
              variant="secondary"
              label={t('sources.add')}
              onPress={() => router.push('/source/add')}
              fullWidth
            />
          </View>
        </View>

        {!session ? (
          <ThemedText variant="bodyMedium" tone="secondary">
            {t('sources.empty.body')}
          </ThemedText>
        ) : error ? (
          <View style={styles.state}>
            <ThemedText variant="bodyMedium" tone="error">
              {t(`error.${error}`)}
            </ThemedText>
            <ThemedButton
              variant="secondary"
              size="sm"
              label={t('common.retry')}
              onPress={() => load(true)}
            />
          </View>
        ) : sources === null ? (
          // Cold only: this screen has no local cache to seed from, so a
          // skeleton here is the truth rather than a flash.
          <ThemedText variant="bodyMedium" tone="tertiary">
            {t('common.loading')}
          </ThemedText>
        ) : sources.length === 0 ? (
          <View style={styles.state}>
            <ThemedText variant="headlineMedium">{t('sources.empty.title')}</ThemedText>
            <ThemedText variant="bodyMedium" tone="secondary">
              {t('sources.empty.body')}
            </ThemedText>
          </View>
        ) : (
          <View style={styles.list}>
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('sources.count', { count: sources.length })}
            </ThemedText>
            {sources.map((source) => (
              <SourceRow
                key={source.id}
                source={source}
                onPress={() => router.push(`/source/${encodeURIComponent(source.id)}`)}
                onRemove={() => void remove(source)}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    paddingHorizontal: Spacing.screenPadding,
    paddingVertical: Spacing.sm,
    gap: Spacing.xxs,
  },
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  // Each button gets its own flexing wrapper. `flex: 1` on a ThemedButton in a
  // column-direction parent stretches it vertically — see the anti-patterns.
  action: { flex: 1 },
  state: { gap: Spacing.sm, alignItems: 'flex-start' },
  list: { gap: Spacing.xs },
});
