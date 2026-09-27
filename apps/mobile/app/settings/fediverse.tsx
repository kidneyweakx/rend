import { formatSource, type SourceSummary } from '@repo/core';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SettingsSection } from '../../components/settings/SettingsList';
import {
  SourceRow,
  deviceSourceStatus,
  serverSourceStatus,
} from '../../components/sources/SourceRow';
import { ThemedButton, ThemedSurface, ThemedText } from '../../components/themed';
import { Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchSubscriptions, unsubscribeFromSource } from '../../libs/api/xrend';
import {
  DEVICE_SOURCES_MAX,
  syncDeviceSources,
  useDeviceSourceStates,
  useDeviceSources,
  useFetchMode,
} from '../../libs/fediverse';
import { invalidateFeed } from '../../libs/feed/use-feed';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';

/** Long enough that coming back from a source's detail is free. */
const REFRESH_COOLDOWN_MS = 30_000;

/**
 * Fediverse 來源 — managing where the fediverse half of the feed comes from.
 *
 * Diagnostics and management, not the daily way in (spec §9.4). Everything
 * technical about a source — which door it is read through, when it last
 * worked and how it failed — lives here and on the detail screen, so the feed
 * and search can keep talking about 人物 and 頻道.
 *
 * Two places a source can live, and the screen says which is which rather than
 * merging them into one list: a source this phone reads by itself is private to
 * this phone, and one xrend reads is known to xrend. Blurring that would be
 * hiding the one thing the choice is about.
 */
export default function FediverseSourcesScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();

  const { sources: deviceSources, remove: removeDevice } = useDeviceSources();
  const states = useDeviceSourceStates();
  const [mode, setMode, signedIn] = useFetchMode();

  const [server, setServer] = useState<SourceSummary[] | null>(null);
  const [serverError, setServerError] = useState<ApiErrorCode | null>(null);
  const [fetching, setFetching] = useState(false);
  const [deferred, setDeferred] = useState(0);
  const lastLoadedAt = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback((force: boolean) => {
    if (!force && Date.now() - lastLoadedAt.current < REFRESH_COOLDOWN_MS) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    // No `setServer(null)`: a silent refresh keeps the rows on screen.
    fetchSubscriptions(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setServer(response.sources);
        setServerError(null);
        lastLoadedAt.current = Date.now();
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setServerError(caught instanceof ApiError ? caught.code : 'unknown');
      });
  }, []);

  useFocusEffect(
    useCallback(() => {
      load(false);
      return () => inFlight.current?.abort();
    }, [load])
  );

  const fetchNow = async () => {
    if (fetching) return;
    setFetching(true);
    try {
      const summary = await syncDeviceSources({ force: true });
      setDeferred(summary?.deferred ?? 0);
      if (summary && (summary.imported > 0 || summary.withdrawn.length > 0)) invalidateFeed();
    } finally {
      setFetching(false);
    }
  };

  const removeServer = useCallback(async (source: SourceSummary) => {
    // Optimistic: unsubscribing is reversible and the row disappearing on tap
    // is the whole feedback. A failure puts it back.
    setServer((current) => current?.filter((entry) => entry.id !== source.id) ?? current);
    try {
      await unsubscribeFromSource(source.source);
    } catch {
      setServer((current) => (current ? [source, ...current] : current));
    }
  }, []);

  const presets = server?.filter((source) => source.preset) ?? [];
  const mine = server?.filter((source) => !source.preset) ?? [];
  const open = (id: string) => router.push(`/source/${encodeURIComponent(id)}`);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('fediverse.title') }} />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <ThemedText variant="bodySmall" tone="secondary">
          {t('fediverse.subtitle')}
        </ThemedText>

        <ThemedButton
          size="lg"
          label={t('menu.entry.title')}
          onPress={() => router.push('/source/menu')}
          fullWidth
        />

        <SettingsSection title={t('fediverse.mode.section')}>
          <View style={styles.modes}>
            <ModeOption
              selected={mode === 'device'}
              label={t('fediverse.mode.device')}
              help={t('fediverse.mode.device.help')}
              onPress={() => setMode('device')}
            />
            <ModeOption
              selected={mode === 'server'}
              disabled={!signedIn}
              label={t('fediverse.mode.server')}
              help={signedIn ? t('fediverse.mode.server.help') : t('fediverse.mode.guest')}
              onPress={() => setMode('server')}
            />
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('fediverse.mode.note')}
            </ThemedText>
          </View>
        </SettingsSection>

        <View style={styles.list}>
          <View style={styles.sectionHead}>
            <ThemedText variant="titleSmall" tone="secondary" style={styles.flex}>
              {t('fediverse.device.section')}
            </ThemedText>
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('fediverse.device.count', { count: deviceSources.length, max: DEVICE_SOURCES_MAX })}
            </ThemedText>
          </View>
          {deviceSources.length === 0 ? (
            <ThemedText variant="bodySmall" tone="tertiary">
              {t('fediverse.device.empty')}
            </ThemedText>
          ) : (
            <>
              {deviceSources.map((entry) => (
                <SourceRow
                  key={entry.id}
                  label={formatSource(entry.source)}
                  kind={entry.source.kind}
                  category={entry.category}
                  status={deviceSourceStatus(states === null ? null : states.get(entry.id), t)}
                  onPress={() => open(entry.id)}
                  onRemove={() => void removeDevice(entry.id)}
                />
              ))}
              <ThemedButton
                variant="secondary"
                size="sm"
                label={fetching ? t('fediverse.device.fetching') : t('fediverse.device.fetchNow')}
                loading={fetching}
                disabled={fetching}
                onPress={() => void fetchNow()}
              />
              {/* Said out loud: quietly reading only the first eight and
                  looking caught up would be the lie. */}
              {deferred > 0 ? (
                <ThemedText variant="captionSmall" tone="tertiary">
                  {t('fediverse.device.deferred', { count: deferred })}
                </ThemedText>
              ) : null}
            </>
          )}
        </View>

        {signedIn ? (
          <View style={styles.list}>
            <ThemedText variant="titleSmall" tone="secondary">
              {t('fediverse.server.section')}
            </ThemedText>
            {serverError ? (
              <View style={styles.state}>
                <ThemedText variant="bodySmall" tone="error">
                  {t(`error.${serverError}`)}
                </ThemedText>
                <ThemedButton
                  variant="secondary"
                  size="sm"
                  label={t('common.retry')}
                  onPress={() => load(true)}
                />
              </View>
            ) : server === null ? (
              <ThemedText variant="bodySmall" tone="tertiary">
                {t('common.loading')}
              </ThemedText>
            ) : mine.length === 0 ? (
              <ThemedText variant="bodySmall" tone="tertiary">
                {t('fediverse.server.empty')}
              </ThemedText>
            ) : (
              mine.map((source) => (
                <SourceRow
                  key={source.id}
                  label={source.label}
                  kind={source.source.kind}
                  category={source.category}
                  status={serverSourceStatus(source, t)}
                  onPress={() => open(source.id)}
                  onRemove={() => void removeServer(source)}
                />
              ))
            )}
          </View>
        ) : null}

        {/* The instance's own sources. Always shown: they are what this xrend
            reads for everybody, and seeing them is how someone learns what a
            source is before being asked to pick one. */}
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
                label={source.label}
                kind={source.source.kind}
                category={source.category}
                status={null}
                onPress={() => open(source.id)}
              />
            ))}
          </View>
        ) : null}

        <View style={styles.actions}>
          <View style={styles.flex}>
            <ThemedButton
              variant="secondary"
              label={t('sources.discover')}
              onPress={() => router.push('/source/discover')}
              fullWidth
            />
          </View>
          <View style={styles.flex}>
            <ThemedButton
              label={t('sources.add')}
              onPress={() => router.push('/source/add')}
              fullWidth
            />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

/** One of the two answers to "who fetches a new source". */
function ModeOption({
  selected,
  disabled = false,
  label,
  help,
  onPress,
}: {
  selected: boolean;
  disabled?: boolean;
  label: string;
  help: string;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={() => {
        hapticsBridge.selection();
        onPress();
      }}>
      <ThemedSurface
        variant={selected ? 'elevated' : 'outlined'}
        style={[
          styles.mode,
          { borderColor: selected ? theme.accent : theme.glassBorder, opacity: disabled ? 0.6 : 1 },
        ]}>
        <ThemedText variant="titleSmall">{label}</ThemedText>
        <ThemedText variant="captionSmall" tone="secondary">
          {help}
        </ThemedText>
      </ThemedSurface>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  modes: { gap: Spacing.sm },
  mode: {
    gap: Spacing.xxs,
    padding: Spacing.md,
    minHeight: Size.minTouchTarget,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  list: { gap: Spacing.xs },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.xs },
  flex: { flex: 1 },
  state: { gap: Spacing.sm, alignItems: 'flex-start' },
  // Each button gets its own flexing wrapper — see the anti-patterns in CLAUDE.md.
  actions: { flexDirection: 'row', gap: Spacing.sm },
});
