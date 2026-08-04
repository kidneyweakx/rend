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
 * The instance's own sources lead the screen and are always there. Opening onto
 * an empty list under a 「pick a fediverse server」 button asked people to
 * already know what the fediverse is before xrend showed them anything —
 * choosing your own is the step after seeing what a source is.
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
      // No session check: the presets are readable as a guest, and skipping the
      // load for one would leave them on the loading line forever.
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
    []
  );

  useFocusEffect(
    useCallback(() => {
      load(false);
      return () => inFlight.current?.abort();
    }, [load])
  );

  // Two sections, one list from the server. Split here rather than asking for
  // two arrays: `preset` is on the row anyway, because the detail screen needs
  // to know whether there is anything to unsubscribe from.
  const presets = sources?.filter((source) => source.preset) ?? [];
  const mine = sources?.filter((source) => !source.preset) ?? [];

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
        {error ? (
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
        ) : (
          <>
            {/* The instance's own sources, first and always. This screen used
                to open onto an empty list and a button telling people to go
                pick a fediverse server, which asks them to already know what
                the fediverse is. These are what it reads today. */}
            {presets.length > 0 ? (
              <View style={styles.list}>
                <ThemedText variant="titleSmall" tone="secondary">
                  {t('sources.preset.section')}
                </ThemedText>
                <ThemedText variant="captionSmall" tone="tertiary">
                  {t('sources.preset.help')}
                </ThemedText>
                {presets.map((source) => (
                  <SourceRow
                    key={source.id}
                    source={source}
                    onPress={() => router.push(`/source/${encodeURIComponent(source.id)}`)}
                    onRemove={() => undefined}
                  />
                ))}
              </View>
            ) : null}

            {mine.length > 0 ? (
              <View style={styles.list}>
                <ThemedText variant="titleSmall" tone="secondary">
                  {t('sources.mine.section')}
                </ThemedText>
                {mine.map((source) => (
                  <SourceRow
                    key={source.id}
                    source={source}
                    onPress={() => router.push(`/source/${encodeURIComponent(source.id)}`)}
                    onRemove={() => void remove(source)}
                  />
                ))}
              </View>
            ) : null}
          </>
        )}

        {/* Adding your own comes after seeing what is already here — it is the
            step you take once you know what a source is, not the first thing
            asked of you. Needs an account; a guest gets sent to sign in by the
            route guard rather than by a disabled button. */}
        <View style={styles.addSection}>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('sources.addYourOwn')}
          </ThemedText>
          <View style={styles.actions}>
            <View style={styles.action}>
              <ThemedButton
                variant="secondary"
                label={t('sources.discover')}
                onPress={() => router.push(session ? '/source/discover' : '/sign-in')}
                fullWidth
              />
            </View>
            <View style={styles.action}>
              <ThemedButton
                variant="secondary"
                label={t('sources.add')}
                onPress={() => router.push(session ? '/source/add' : '/sign-in')}
                fullWidth
              />
            </View>
          </View>
        </View>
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
  addSection: { gap: Spacing.xs },
});
