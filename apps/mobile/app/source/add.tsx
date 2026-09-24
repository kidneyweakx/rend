import type {
  PostCategory,
  SourceCheck,
  SourceProbeResponse,
  SourceRead,
  SourceRef,
} from '@repo/core';
import {
  POST_CATEGORIES,
  SUGGESTED_SOURCE_TAGS,
  checkActorSource,
  checkTagSource,
  sourceId,
} from '@repo/core';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemedButton, ThemedInput, ThemedSurface, ThemedText } from '../../components/themed';
import { Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { probeSource, subscribeToSource } from '../../libs/api/xrend';
import {
  DEVICE_SOURCES_MAX,
  addDeviceSourceSync,
  importProbeRead,
  probeOnDevice,
  syncDeviceSources,
  useFetchMode,
  type FetchMode,
} from '../../libs/fediverse';
import { invalidateFeed } from '../../libs/feed/use-feed';
import { useT } from '../../libs/i18n';
import { localProfileKey } from '../../libs/algorithm';
import { prefs } from '../../libs/storage';

type Kind = 'tag' | 'actor';

/**
 * Adding a 聯邦來源, with the check that makes it honest.
 *
 * Nothing is subscribable until the server has actually been asked. That is not
 * caution, it is the difference between a feature and a lie: g0v.social refuses
 * every hashtag read to anyone without an account there, and matters.town has
 * no hashtag API at all — so a subscribe button offered on faith would hand
 * someone a row that stays empty forever and looks like a bug in xrend.
 *
 * The validation on the way in is the same `@repo/core` code the API runs, so
 * what this screen refuses is exactly what the server would refuse — including
 * a tag hot enough to name a fight, which is rejected here for the same reason
 * a 話題 is: a tag is a whole room's name and there is no softened version.
 *
 * Two places a source can go (`libs/fediverse/device-sources.ts`). On this
 * phone, the probe runs *from* this phone with the same core reader, and
 * confirming imports from that very read — asking the same server twice in ten
 * seconds is how a phone gets rate-limited. With xrend, the server probes and
 * subscribes as before. A guest has only the first.
 */
export default function AddSourceScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();

  const params = useLocalSearchParams<{ host?: string }>();
  const [kind, setKind] = useState<Kind>('tag');
  const [host, setHost] = useState(params.host ?? '');
  const [tag, setTag] = useState('');
  const [actor, setActor] = useState('');
  const [category, setCategory] = useState<PostCategory>('soft_daily');
  const [defaultWhere, , signedIn] = useFetchMode();
  const [where, setWhere] = useState<FetchMode>(defaultWhere);

  const [probe, setProbe] = useState<SourceProbeResponse | null>(null);
  // The device probe's read, kept so confirming can import from it. Not state:
  // nothing renders from it, and a second copy in state would be one more
  // thing to keep in step with `probe`.
  const probeRead = useRef<{ id: string; where: FetchMode; read: SourceRead | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  // Derived, not mirrored into state: the validity of what is typed is a pure
  // function of what is typed, and a second copy would be one edit away from
  // disagreeing with the server's answer.
  const checked: SourceCheck = useMemo(
    () => (kind === 'tag' ? checkTagSource(host, tag) : checkActorSource(actor, host || undefined)),
    [kind, host, tag, actor]
  );

  const ref: SourceRef | null = checked.ok ? checked.source : null;
  // Any edit invalidates the result — a probe of klog.tw says nothing about the
  // host somebody just retyped. Compared through `sourceId` from @repo/core,
  // which is the same function that built the id the server answered with.
  const probeMatches =
    probe !== null &&
    ref !== null &&
    probe.id === sourceId(ref) &&
    probeRead.current?.where === where;

  const runProbe = () => {
    if (!ref) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setError(null);
    setNotice(null);

    const asked: FetchMode = where;
    const request =
      asked === 'device'
        ? probeOnDevice(ref, category).then(({ response, read }) => {
            probeRead.current = { id: response.id, where: asked, read };
            return response;
          })
        : probeSource(ref, controller.signal).then((response) => {
            // The server keeps its own read; there is nothing to carry over.
            probeRead.current = { id: response.id, where: asked, read: null };
            return response;
          });

    request
      .then((response) => {
        if (controller.signal.aborted) return;
        setProbe(response);
        setBusy(false);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof ApiError ? caught.code : 'unknown');
        setBusy(false);
      });
  };

  const confirm = () => {
    if (!ref) return;
    setBusy(true);
    setError(null);
    setNotice(null);

    if (where === 'device') {
      const added = addDeviceSourceSync(prefs, localProfileKey(prefs), { source: ref, category });
      if (!added.ok) {
        setNotice(
          added.reason === 'full'
            ? t('sources.add.full', { count: DEVICE_SOURCES_MAX })
            : t('sources.add.duplicate')
        );
        setBusy(false);
        return;
      }
      const kept = probeRead.current;
      const read = kept && kept.id === added.source.id && kept.where === 'device' ? kept.read : null;
      if (!read) syncDeviceSources().catch(() => undefined);
      // The import is a bonus on top of the list write, which already happened:
      // if it fails, the next feed refresh reads the source anyway.
      void (read ? importProbeRead(added.source, read) : Promise.resolve())
        .catch(() => undefined)
        .finally(() => {
          invalidateFeed();
          router.back();
        });
      return;
    }

    subscribeToSource(ref, category)
      .then(() => {
        invalidateFeed();
        router.back();
      })
      .catch((caught: unknown) => {
        setError(caught instanceof ApiError ? caught.code : 'unknown');
        setBusy(false);
      });
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('sources.add.title') }} />

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        {/* Only offered to someone who has an account for the server to hold
            a subscription against. A guest's sources live on the phone. */}
        {signedIn ? (
          <Field label={t('sources.add.where')}>
            <View style={styles.row}>
              {(['device', 'server'] as const).map((option) => (
                <View key={option} style={styles.flex}>
                  <ThemedButton
                    size="sm"
                    variant={where === option ? 'primary' : 'secondary'}
                    haptic="selection"
                    label={t(`sources.add.where.${option}`)}
                    onPress={() => {
                      setWhere(option);
                      setProbe(null);
                    }}
                    fullWidth
                  />
                </View>
              ))}
            </View>
            <ThemedText variant="captionSmall" tone="tertiary">
              {t(where === 'device' ? 'fediverse.mode.device.help' : 'fediverse.mode.server.help')}
            </ThemedText>
          </Field>
        ) : null}

        <View style={styles.row}>
          {(['tag', 'actor'] as const).map((option) => (
            <View key={option} style={styles.flex}>
              <ThemedButton
                size="sm"
                variant={kind === option ? 'primary' : 'secondary'}
                haptic="selection"
                label={t(`sources.add.kind.${option}`)}
                onPress={() => {
                  setKind(option);
                  setProbe(null);
                }}
                fullWidth
              />
            </View>
          ))}
        </View>

        {kind === 'tag' ? (
          <>
            <Field label={t('sources.add.host')}>
              <ThemedInput
                value={host}
                onChangeText={(next) => {
                  setHost(next);
                  setProbe(null);
                }}
                placeholder={t('sources.add.hostPlaceholder')}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />
            </Field>
            <Field label={t('sources.add.tag')}>
              <ThemedInput
                value={tag}
                onChangeText={(next) => {
                  setTag(next);
                  setProbe(null);
                }}
                placeholder={t('sources.add.tagPlaceholder')}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {/* Picking a server out of a directory of thousands and then
                  being handed an empty box is not a step anybody can take —
                  you would have to already know what people over there tag
                  things. Suggestions, not a ranking; see the note in core. */}
              <View style={styles.suggestions}>
                {SUGGESTED_SOURCE_TAGS.map((suggestion) => (
                  <ThemedButton
                    key={suggestion}
                    size="sm"
                    variant={tag === suggestion ? 'primary' : 'secondary'}
                    haptic="selection"
                    label={`#${suggestion}`}
                    onPress={() => {
                      setTag(suggestion);
                      setProbe(null);
                    }}
                  />
                ))}
              </View>
            </Field>
          </>
        ) : (
          <Field label={t('sources.add.actor')}>
            <ThemedInput
              value={actor}
              onChangeText={(next) => {
                setActor(next);
                setProbe(null);
              }}
              placeholder={t('sources.add.actorPlaceholder')}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </Field>
        )}

        {/* Only once there is something typed: an empty form is not a mistake. */}
        {!checked.ok && (host || tag || actor) ? (
          <ThemedText variant="captionSmall" tone="error">
            {t(`sources.add.rejected.${checked.reason}`)}
          </ThemedText>
        ) : null}

        <Field label={t('sources.add.category')} help={t('sources.add.categoryHelp')}>
          <View style={styles.categories}>
            {POST_CATEGORIES.map((option) => (
              <ThemedButton
                key={option}
                size="sm"
                variant={category === option ? 'primary' : 'secondary'}
                haptic="selection"
                label={t(`category.${option}`)}
                onPress={() => setCategory(option)}
              />
            ))}
          </View>
        </Field>

        {error ? (
          <ThemedText variant="bodyMedium" tone="error">
            {t(`error.${error}`)}
          </ThemedText>
        ) : null}

        {notice ? (
          <ThemedText variant="bodyMedium" tone="secondary">
            {notice}
          </ThemedText>
        ) : null}

        {probeMatches ? <ProbeResult probe={probe} /> : null}

        {probeMatches && probe.readable ? (
          <ThemedButton
            size="lg"
            label={t('sources.add.subscribe')}
            haptic="success"
            loading={busy}
            disabled={busy}
            onPress={confirm}
            fullWidth
          />
        ) : (
          <ThemedButton
            size="lg"
            label={busy ? t('sources.add.checking') : t('sources.add.check')}
            loading={busy}
            disabled={!ref || busy}
            onPress={runProbe}
            fullWidth
          />
        )}
      </ScrollView>
    </View>
  );
}

/** What the server actually found, in the words it is willing to stand behind. */
function ProbeResult({ probe }: { probe: SourceProbeResponse }) {
  const t = useT();

  return (
    <ThemedSurface variant="sunken" padded style={styles.probe}>
      <ThemedText variant="bodyMedium" numberOfLines={1}>
        {probe.label}
      </ThemedText>

      {probe.readable ? (
        <ThemedText variant="captionSmall" tone={probe.usable > 0 ? 'success' : 'secondary'}>
          {probe.usable > 0
            ? t('sources.probe.ok', { sampled: probe.sampled, usable: probe.usable })
            : t('sources.probe.okEmpty')}
        </ThemedText>
      ) : (
        <ThemedText variant="captionSmall" tone="error">
          {t(`sources.problem.${probe.problem ?? 'unreachable'}`)}
        </ThemedText>
      )}

      {/* Only when nodeinfo actually answered. Guessing the software from the
          URL shape would be inventing a fact about someone else's server. */}
      <ThemedText variant="captionSmall" tone="tertiary">
        {probe.software
          ? t('sources.probe.software', { software: probe.software })
          : t('sources.probe.softwareUnknown')}
      </ThemedText>
    </ThemedSurface>
  );
}

function Field({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.field}>
      <ThemedText variant="titleSmall" tone="secondary">
        {label}
      </ThemedText>
      {help ? (
        <ThemedText variant="captionSmall" tone="tertiary">
          {help}
        </ThemedText>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  row: { flexDirection: 'row', gap: Spacing.sm },
  flex: { flex: 1 },
  field: { gap: Spacing.xs },
  categories: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  suggestions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  probe: { gap: Spacing.xxs },
});
