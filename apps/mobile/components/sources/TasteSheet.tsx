import {
  POST_CATEGORIES,
  formatSource,
  sourceId,
  type PostCategory,
  type SourceRef,
} from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconSize, Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import type { ApiErrorCode } from '../../libs/api/client';
import { useCups } from '../../libs/cups';
import { DEVICE_SOURCES_MAX, useFetchMode, type FetchMode } from '../../libs/fediverse';
import {
  addSourceTopping,
  isOnDeviceList,
  orderSource,
  tasteSource,
  toppingForSource,
  type CupToppingResult,
  type Taste,
} from '../../libs/fediverse/order';
import { useT, type TranslationKey } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { MiniCup, ToppingIcon } from '../cups/art/Glyphs';
import { categoryTint, teaPalette } from '../cups/art/palette';
import { ThemedButton, ThemedSurface, ThemedText } from '../themed';

export interface TasteSheetProps {
  source: SourceRef | null;
  /** The category a menu line declares; `null` lets the person pick one. */
  category: PostCategory | null;
  /** A display name the caller already knows (a directory person). */
  displayName?: string | null;
  onClose: () => void;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'tasting' }
  | { kind: 'tasted'; taste: Taste }
  | { kind: 'failed'; error: ApiErrorCode }
  | { kind: 'ordering'; taste: Taste }
  | { kind: 'ordered'; where: FetchMode }
  | { kind: 'refused'; taste: Taste; reason: 'duplicate' | 'full' | 'api'; error?: ApiErrorCode };

function localId(prefix: string): string {
  const randomUUID = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.();
  return `${prefix}_${randomUUID?.replace(/-/g, '') ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
}

/**
 * 試喝 → 點這杯 → (也加料到這杯).
 *
 * One sheet for every way a source is picked — a menu line, a branch's
 * directory, a handle pasted into search — so every one of them is tasted
 * before it is ordered and says exactly where it went.
 */
export function TasteSheet({ source, category: declared, displayName, onClose }: TasteSheetProps) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme, isDark } = useTheme();
  const [defaultWhere, , signedIn] = useFetchMode();
  const { activeCup, save, state: cupsState } = useCups();

  const [where, setWhere] = useState<FetchMode>(defaultWhere);
  const [picked, setPicked] = useState<PostCategory>('soft_daily');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [toppingResult, setToppingResult] = useState<CupToppingResult | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  const category = declared ?? picked;
  const key = source ? sourceId(source) : null;

  // A new source is a new order: nothing from the last one carries over.
  useEffect(() => {
    inFlight.current?.abort();
    setPhase({ kind: 'idle' });
    setToppingResult(null);
    setWhere(defaultWhere);
    setPicked('soft_daily');
    // `defaultWhere` is read once per source on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const palette = useMemo(
    () => teaPalette(theme, isDark, categoryTint(theme, category)),
    [theme, isDark, category]
  );
  const alreadyOnPhone = source ? isOnDeviceList(source) : false;

  if (!source) return null;

  const taste = () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setPhase({ kind: 'tasting' });
    void tasteSource(source, category, where, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setPhase(result.ok ? { kind: 'tasted', taste: result.taste } : { kind: 'failed', error: result.error });
    });
  };

  const order = (tasted: Taste) => {
    setPhase({ kind: 'ordering', taste: tasted });
    void orderSource(source, category, tasted).then((result) => {
      if (result.ok) {
        hapticsBridge.success();
        setPhase({ kind: 'ordered', where: result.where });
        return;
      }
      if (result.reason === 'duplicate' || result.reason === 'full') {
        setPhase({ kind: 'refused', taste: tasted, reason: result.reason });
      } else if (result.reason === 'api') {
        setPhase({ kind: 'refused', taste: tasted, reason: 'api', error: result.error });
      } else {
        setPhase({ kind: 'tasted', taste: tasted });
      }
    });
  };

  const addToCup = () => {
    if (!activeCup) return;
    const result = addSourceTopping(
      cupsState,
      activeCup.id,
      toppingForSource(source, localId('topping'), displayName),
      save
    );
    if (result === 'added') hapticsBridge.success();
    setToppingResult(result);
  };

  const tasted = phase.kind === 'tasted' || phase.kind === 'ordering' || phase.kind === 'refused' ? phase.taste : null;
  const canTaste = phase.kind === 'idle' || phase.kind === 'failed' || phase.kind === 'tasting';
  const kindLabel = t(source.kind === 'actor' ? 'fediverse.detail.kind.actor' : 'fediverse.detail.kind.tag');
  const toppingKind = source.kind === 'actor' ? 'person' : 'semantic';

  return (
    <Modal transparent visible animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={t('common.close')} />
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.background.secondary, paddingBottom: insets.bottom + Spacing.lg },
          ]}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.head}>
              <MiniCup palette={palette} size={48} pearls={source.kind === 'tag' ? 4 : 2} />
              <View style={styles.headText}>
                <ThemedText variant="captionSmall" tone="tertiary">
                  {kindLabel} · {source.host}
                </ThemedText>
                <ThemedText variant="headlineMedium" numberOfLines={2}>
                  {displayName ?? (source.kind === 'tag' ? `#${source.tag}` : `@${source.user}`)}
                </ThemedText>
                <ThemedText variant="captionSmall" tone="secondary" numberOfLines={1}>
                  {formatSource(source)}
                </ThemedText>
              </View>
            </View>

            {declared ? (
              <ThemedText variant="bodySmall" tone="secondary">
                {t('menu.taste.declared', { category: t(`category.${declared}`) })}
              </ThemedText>
            ) : (
              <View style={styles.field}>
                <ThemedText variant="titleSmall" tone="secondary">
                  {t('sources.add.category')}
                </ThemedText>
                <ThemedText variant="captionSmall" tone="tertiary">
                  {t('sources.add.categoryHelp')}
                </ThemedText>
                <View style={styles.chips}>
                  {POST_CATEGORIES.map((option) => (
                    <ThemedButton
                      key={option}
                      size="sm"
                      variant={picked === option ? 'primary' : 'secondary'}
                      haptic="selection"
                      label={t(`category.${option}`)}
                      disabled={!canTaste}
                      onPress={() => setPicked(option)}
                    />
                  ))}
                </View>
              </View>
            )}

            {signedIn && canTaste ? (
              <View style={styles.field}>
                <ThemedText variant="titleSmall" tone="secondary">
                  {t('sources.add.where')}
                </ThemedText>
                <View style={styles.row}>
                  {(['device', 'server'] as const).map((option) => (
                    <View key={option} style={styles.flex}>
                      <ThemedButton
                        size="sm"
                        variant={where === option ? 'primary' : 'secondary'}
                        haptic="selection"
                        label={t(`sources.add.where.${option}`)}
                        onPress={() => setWhere(option)}
                        fullWidth
                      />
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {where === 'device' && canTaste ? (
              <ThemedText variant="captionSmall" tone="tertiary">
                {t('menu.taste.ip', { host: source.host })}
              </ThemedText>
            ) : null}

            {phase.kind === 'failed' ? (
              <ThemedText variant="bodySmall" tone="error">
                {t(`error.${phase.error}`)}
              </ThemedText>
            ) : null}

            {tasted ? <TasteResultView taste={tasted} /> : null}

            {phase.kind === 'refused' ? (
              <ThemedText variant="bodySmall" tone={phase.reason === 'api' ? 'error' : 'secondary'}>
                {phase.reason === 'duplicate'
                  ? t('sources.add.duplicate')
                  : phase.reason === 'full'
                    ? t('sources.add.full', { count: DEVICE_SOURCES_MAX })
                    : t(`error.${phase.error ?? 'unknown'}`)}
              </ThemedText>
            ) : null}

            {phase.kind === 'ordered' ? (
              <ThemedSurface variant="sunken" padded style={styles.done}>
                <Ionicons name="checkmark-circle" size={IconSize.md} color={theme.status.success} />
                <ThemedText variant="bodyMedium" style={styles.flex}>
                  {t(phase.where === 'device' ? 'menu.taste.ordered.device' : 'menu.taste.ordered.server')}
                </ThemedText>
              </ThemedSurface>
            ) : null}

            {/* §10.3: ordering a source and flavouring a cup are two choices.
                The second is offered, never folded into the first. */}
            {(phase.kind === 'ordered' || (alreadyOnPhone && phase.kind !== 'ordering')) && activeCup ? (
              toppingResult ? (
                <ThemedText variant="bodySmall" tone={toppingResult === 'added' ? 'success' : 'secondary'}>
                  {t(`menu.taste.topping.${toppingResult}` as TranslationKey, { cup: activeCup.name })}
                </ThemedText>
              ) : (
                <ThemedButton
                  variant="outline"
                  label={t('menu.taste.topping', { cup: activeCup.name })}
                  icon={<ToppingIcon kind={toppingKind} size={18} palette={palette} />}
                  onPress={addToCup}
                  fullWidth
                />
              )
            ) : null}

            {alreadyOnPhone && phase.kind === 'idle' ? (
              <ThemedText variant="bodySmall" tone="secondary">
                {t('menu.taste.already')}
              </ThemedText>
            ) : null}

            {phase.kind === 'ordered' ? (
              <ThemedButton label={t('common.done')} onPress={onClose} fullWidth />
            ) : tasted && tasted.probe.readable && phase.kind !== 'refused' ? (
              <ThemedButton
                size="lg"
                label={t('menu.taste.order')}
                haptic="success"
                loading={phase.kind === 'ordering'}
                disabled={phase.kind === 'ordering'}
                onPress={() => order(tasted)}
                fullWidth
              />
            ) : canTaste && !(alreadyOnPhone && where === 'device') ? (
              <ThemedButton
                size="lg"
                label={
                  phase.kind === 'tasting'
                    ? t('menu.taste.tasting', { host: source.host })
                    : t('menu.taste.action')
                }
                loading={phase.kind === 'tasting'}
                disabled={phase.kind === 'tasting'}
                onPress={taste}
                fullWidth
              />
            ) : null}

            <ThemedButton variant="ghost" label={t('common.close')} onPress={onClose} fullWidth />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** What the source answered, in the words it will stand behind. */
function TasteResultView({ taste }: { taste: Taste }) {
  const t = useT();
  const { probe, sample } = taste;
  return (
    <View style={styles.result}>
      {probe.readable ? (
        <ThemedText variant="bodySmall" tone={probe.usable > 0 ? 'success' : 'secondary'}>
          {probe.usable > 0
            ? t('sources.probe.ok', { sampled: probe.sampled, usable: probe.usable })
            : t('sources.probe.okEmpty')}
        </ThemedText>
      ) : (
        <ThemedText variant="bodySmall" tone="error">
          {t(`sources.problem.${probe.problem ?? 'unreachable'}` as TranslationKey)}
        </ThemedText>
      )}

      {probe.readable && taste.where === 'server' ? (
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('menu.taste.sample.server')}
        </ThemedText>
      ) : null}

      {sample.length > 0 ? (
        <>
          <ThemedText variant="titleSmall" tone="secondary">
            {t('menu.taste.sample')}
          </ThemedText>
          {sample.map((post) => (
            <ThemedSurface key={post.remote.objectId} variant="card" padded style={styles.sampleCard}>
              <ThemedText variant="bodyMedium" numberOfLines={6}>
                {post.text}
              </ThemedText>
              <View style={styles.sampleMeta}>
                <ThemedText variant="captionSmall" tone="tertiary" numberOfLines={1} style={styles.flex}>
                  {post.remote.displayName ?? post.remote.handle}
                </ThemedText>
                {post.softenedBy !== 'none' ? (
                  <ThemedText variant="captionSmall" tone="secondary">
                    {t('menu.taste.softened')}
                  </ThemedText>
                ) : null}
              </View>
            </ThemedSurface>
          ))}
        </>
      ) : probe.readable && taste.where === 'device' && probe.sampled > 0 ? (
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('menu.taste.sample.none')}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
  },
  content: { gap: Spacing.md, padding: Spacing.xl },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  headText: { flex: 1, gap: 2 },
  field: { gap: Spacing.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  row: { flexDirection: 'row', gap: Spacing.sm },
  flex: { flex: 1 },
  result: { gap: Spacing.sm },
  sampleCard: { gap: Spacing.xs },
  sampleMeta: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  done: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
});
