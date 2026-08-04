import type { DirectoryServer } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemedButton, ThemedText } from '../../components/themed';
import { IconSize, Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchDirectory } from '../../libs/api/xrend';
import { useSession } from '../../libs/auth/use-session';
import { useT } from '../../libs/i18n';

/**
 * Only slugs FediDB actually answers for.
 *
 * Their `?software=` parameter is not uniform: `mastodon`, `pleroma` and
 * `lemmy` return a page, while `misskey` and `peertube` are rejected — 422 for
 * a JSON request, 302 to the API root for a browser-ish one. Consistently, and
 * not because of rate limiting (`x-ratelimit-remaining` was 29 of 30 when
 * tested on 2026-08-04). So Misskey is deliberately absent rather than
 * forgotten. Do not add it back without checking that it answers.
 *
 * Nothing is lost by leaving one out: unfiltered is sorted by user count and
 * Misskey instances are near the top of it, and a domain somebody already knows
 * goes through the add screen, which asks that server itself.
 */
const SOFTWARE: { slug: string | null; label: string }[] = [
  { slug: null, label: 'directory.filter.all' },
  { slug: 'mastodon', label: 'Mastodon' },
  { slug: 'pleroma', label: 'Pleroma' },
  { slug: 'lemmy', label: 'Lemmy' },
];

/**
 * 站台目錄 — browsing the fediverse for somewhere to read, via FediDB.
 *
 * Their index, their ordering (by user count), their numbers. xrend passes it
 * through and says whose it is, rather than re-sorting it into a chart of our
 * own — a directory of other people's communities is the one list where the
 * ranking is somebody else's editorial choice to make.
 *
 * Picking a server does not subscribe to anything. It carries the domain over
 * to the add screen, which then asks that server directly whether we can read
 * it — FediDB knows what software a host runs, not whether it will talk to us.
 */
export default function DiscoverScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const session = useSession();

  const [servers, setServers] = useState<DirectoryServer[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [software, setSoftware] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(
    (nextCursor: string | null, filter: string | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      if (nextCursor) setLoadingMore(true);

      fetchDirectory({
        cursor: nextCursor,
        software: filter ?? undefined,
        signal: controller.signal,
      })
        .then((response) => {
          if (controller.signal.aborted) return;
          // Appending only when paging: a filter change is a new list, and
          // merging the two would show servers the filter excludes.
          setServers((current) =>
            nextCursor && current ? [...current, ...response.servers] : response.servers
          );
          setCursor(response.nextCursor);
          setError(null);
          setLoadingMore(false);
        })
        .catch((caught: unknown) => {
          if (controller.signal.aborted) return;
          setError(caught instanceof ApiError ? caught.code : 'unknown');
          setLoadingMore(false);
        });
    },
    []
  );

  useEffect(() => {
    setServers(null);
    setCursor(null);
    load(null, software);
    return () => inFlight.current?.abort();
  }, [load, software]);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('directory.title') }} />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + Spacing.xxl },
        ]}>
        {/* Credited by name. These counts are FediDB's crawl, not ours. */}
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('directory.subtitle', { provider: 'fedidb.org' })}
        </ThemedText>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filters}>
          {SOFTWARE.map((option) => {
            const active = option.slug === software;
            return (
              <ThemedButton
                key={option.slug ?? 'all'}
                // `sm` is the chip size, and the button already picks a label
                // colour that reads on whatever accent the user chose.
                size="sm"
                variant={active ? 'primary' : 'secondary'}
                haptic="selection"
                label={option.slug ? option.label : t('directory.filter.all')}
                onPress={() => setSoftware(option.slug)}
              />
            );
          })}
        </ScrollView>

        {error ? (
          <View style={styles.state}>
            <ThemedText variant="bodyMedium" tone="error">
              {t(`error.${error}`)}
            </ThemedText>
            <ThemedButton
              variant="secondary"
              size="sm"
              label={t('common.retry')}
              onPress={() => load(null, software)}
            />
          </View>
        ) : servers === null ? (
          <ThemedText variant="bodyMedium" tone="tertiary">
            {t('common.loading')}
          </ThemedText>
        ) : servers.length === 0 ? (
          <ThemedText variant="bodyMedium" tone="secondary">
            {t('directory.empty')}
          </ThemedText>
        ) : (
          <View style={styles.list}>
            {servers.map((server) => (
              <ServerCard
                key={server.domain}
                server={server}
                // Adding needs an account, and `source/add` does not exist
                // without one — pushing it for a guest was a tap that did
                // nothing at all, which is the worst version of a locked door.
                onPress={() =>
                  router.push(
                    session
                      ? `/source/add?host=${encodeURIComponent(server.domain)}`
                      : '/sign-in'
                  )
                }
              />
            ))}

            {cursor ? (
              <ThemedButton
                variant="secondary"
                label={loadingMore ? t('common.loading') : t('directory.more')}
                disabled={loadingMore}
                onPress={() => load(cursor, software)}
                fullWidth
              />
            ) : null}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function ServerCard({ server, onPress }: { server: DirectoryServer; onPress: () => void }) {
  const { theme } = useTheme();
  const t = useT();

  // Every number here is nullable on purpose: FediDB omits stats for servers it
  // could not read. A missing count renders as nothing at all rather than 0 —
  // "0 people" is a claim, and we do not have it to make.
  const facts = [
    server.software,
    server.users !== null ? t('directory.users', { count: server.users }) : null,
    server.monthlyActive !== null
      ? t('directory.monthlyActive', { count: server.monthlyActive })
      : null,
    server.openRegistration === null
      ? null
      : server.openRegistration
        ? t('directory.openRegistration')
        : t('directory.closedRegistration'),
  ].filter((fact): fact is string => Boolean(fact));

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('directory.pick', { domain: server.domain })}
      onPress={onPress}
      style={[
        styles.card,
        { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder },
      ]}>
      <View style={styles.cardHead}>
        <ThemedText variant="bodyMedium" numberOfLines={1} style={styles.cardTitle}>
          {server.domain}
        </ThemedText>
        <Ionicons name="chevron-forward" size={IconSize.sm} color={theme.text.tertiary} />
      </View>

      {facts.length > 0 ? (
        <ThemedText variant="captionSmall" tone="tertiary" numberOfLines={1}>
          {facts.join(' · ')}
        </ThemedText>
      ) : null}

      {server.description ? (
        <ThemedText variant="captionSmall" tone="secondary" numberOfLines={2}>
          {server.description}
        </ThemedText>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    gap: Spacing.md,
    padding: Spacing.screenPadding,
  },
  filters: {
    gap: Spacing.xs,
    paddingRight: Spacing.screenPadding,
  },
  state: { gap: Spacing.sm, alignItems: 'flex-start' },
  list: { gap: Spacing.xs },
  card: {
    gap: Spacing.xxs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  cardTitle: { flex: 1 },
});
