import {
  POST_MAX_LENGTH,
  allowedCategoriesAt,
  isNightSnackTime,
  soften,
  type PostCategory,
  type SoftenResult,
} from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CategoryPicker } from '../components/compose/CategoryPicker';
import { CrossPostPicker } from '../components/compose/CrossPostPicker';
import { HeatMeter } from '../components/compose/HeatMeter';
import { WhateverCelebration } from '../components/compose/WhateverCelebration';
import {
  ThemedButton,
  ThemedIconButton,
  ThemedSurface,
  ThemedText,
} from '../components/themed';
import { Radius, Spacing, Typography, bottomPad } from '../constants/DesignSystem';
import { useTheme } from '../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../libs/api/client';
import { createPost, softenDraft } from '../libs/api/xrend';
import { readFeedSync } from '../libs/feed/feed-cache';
import { invalidateFeed } from '../libs/feed/use-feed';
import { useT, type TranslationKey } from '../libs/i18n';
import { cache, readJson, readString, writeJson, writeString } from '../libs/storage';
import { CACHE_KEYS } from '../libs/storage/keys';
import * as v from 'valibot';
import { TopicInput } from '../components/compose/TopicInput';

/** How long after the last keystroke we ask the server for a better rewrite. */
const SERVER_SOFTEN_DEBOUNCE_MS = 450;

/** A stored draft from an older build could be anything; validate it back in. */
const DraftTopicsSchema = v.array(v.string());

export default function ComposeScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();

  // Drafts survive a dismissed modal — MMKV is synchronous, so this is just a
  // read in the initialiser rather than a loading state.
  const [draft, setDraft] = useState(() => readString(cache, CACHE_KEYS.draft) ?? '');
  const [category, setCategory] = useState<PostCategory>(() => {
    const stored = readString(cache, CACHE_KEYS.draftCategory);
    return stored === 'cat_calories' ||
      stored === 'food_treaty' ||
      stored === 'useless_fact' ||
      stored === 'soft_daily'
      ? stored
      : 'soft_daily';
  });
  const [topics, setTopics] = useState<string[]>(
    () => readJson(cache, CACHE_KEYS.draftTopics, DraftTopicsSchema) ?? []
  );
  // Never restored from the draft cache. A draft that comes back tomorrow
  // should not still be armed to publish somewhere else.
  const [crossPostTo, setCrossPostTo] = useState<string[]>([]);
  const [serverResult, setServerResult] = useState<SoftenResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const [celebrating, setCelebrating] = useState(false);

  // The server decides when night mode starts, so prefer its answer from the
  // last feed response. The device clock is only a fallback for a cold start
  // that has never talked to the API — a skewed clock must not silently block
  // valid daytime posts, and the server enforces the real rule regardless.
  const [nightSnack] = useState(() => {
    const cached = readFeedSync();
    return cached && !cached.isStale
      ? cached.response.mode === 'night_snack'
      : isNightSnackTime(new Date());
  });
  const allowed = allowedCategoriesAt(nightSnack);

  // The same function the API runs. Rendering it on every keystroke is what
  // makes the preview trustworthy: it is not an approximation of the result.
  const local = useMemo(() => soften(draft), [draft]);

  // The server only *upgrades* this — when Gemini Flash is configured its
  // rewrite lands here and replaces the rule output. Until then the two match.
  const preview = serverResult?.original === draft ? serverResult : local;

  const trimmed = draft.trim();
  const remaining = POST_MAX_LENGTH - draft.length;
  const isHot = local.heat.level === 'hot';
  const canPublish = trimmed.length > 0 && remaining >= 0 && !isHot;
  const categoryBlocked = !allowed.includes(category);

  useEffect(() => {
    writeString(cache, CACHE_KEYS.draft, draft || null);
  }, [draft]);

  useEffect(() => {
    writeString(cache, CACHE_KEYS.draftCategory, category);
  }, [category]);

  useEffect(() => {
    writeJson(cache, CACHE_KEYS.draftTopics, topics);
  }, [topics]);

  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    // Nothing to cool down, or nothing typed — do not spend a request.
    if (!trimmed || local.heat.level === 'calm') {
      setServerResult(null);
      return;
    }

    const timer = setTimeout(() => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;

      softenDraft(draft, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setServerResult(result);
        })
        // Offline is fine: the local result is already on screen and is what the
        // server would have produced anyway with the rules softener.
        .catch(() => undefined);
    }, SERVER_SOFTEN_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      inFlight.current?.abort();
    };
  }, [draft, trimmed, local.heat.level]);

  const publish = async () => {
    if (!canPublish || submitting) return;
    setSubmitting(true);
    setError(null);

    try {
      await createPost({ text: draft, category, keepOriginal: true, topics, crossPostTo });
      writeString(cache, CACHE_KEYS.draft, null);
      setTopics([]);
      // Deliberately reset: cross-posting is a decision per post, not a mode.
      setCrossPostTo([]);
      invalidateFeed();
      router.back();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.code : 'unknown');
    } finally {
      setSubmitting(false);
    }
  };

  /** 「算了啦」 — the draft is discarded here and never sent anywhere. */
  const giveUp = () => {
    setDraft('');
    setServerResult(null);
    writeString(cache, CACHE_KEYS.draft, null);
    setCelebrating(true);
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <View style={[styles.header, { paddingTop: insets.top + Spacing.xs }]}>
        <ThemedIconButton
          accessibilityLabel={t('common.close')}
          onPress={() => router.back()}
          icon={(color, size) => <Ionicons name="close" size={size} color={color} />}
        />
        <ThemedText variant="titleLarge">{t('compose.title')}</ThemedText>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: Spacing.xl }]}
        keyboardShouldPersistTaps="handled">
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder={t('compose.placeholder')}
          placeholderTextColor={theme.text.tertiary}
          multiline
          autoFocus
          textAlignVertical="top"
          style={[styles.input, { color: theme.text.primary }]}
        />

        <View style={styles.counterRow}>
          <ThemedText variant="captionSmall" tone={remaining < 0 ? 'error' : 'tertiary'}>
            {remaining < 0
              ? t('compose.overLimit', { count: -remaining })
              : t('compose.remaining', { count: remaining })}
          </ThemedText>
        </View>

        {trimmed.length > 0 ? <HeatMeter heat={local.heat} /> : null}

        {preview.changes.length > 0 ? (
          <ThemedSurface variant="sunken" padded style={styles.preview}>
            <View style={styles.previewHeader}>
              <ThemedText variant="titleSmall">{t('compose.cooled.title')}</ThemedText>
              <ThemedText variant="captionSmall" tone="tertiary">
                {t(`compose.cooled.engine.${preview.engine}` as TranslationKey)}
              </ThemedText>
            </View>
            <ThemedText variant="bodyMedium">{preview.text}</ThemedText>
          </ThemedSurface>
        ) : null}

        {isHot ? (
          <ThemedText variant="bodySmall" tone="error">
            {t('compose.hint.hot')}
          </ThemedText>
        ) : preview.changes.length > 0 ? (
          <ThemedText variant="bodySmall" tone="secondary">
            {t('compose.hint.warm')}
          </ThemedText>
        ) : null}

        <TopicInput topics={topics} onChange={setTopics} />

        <View style={styles.categoryBlock}>
          <ThemedText variant="titleSmall" tone="secondary">
            {t('compose.category')}
          </ThemedText>
          <CategoryPicker value={category} onChange={setCategory} allowed={allowed} />
          {categoryBlocked ? (
            <ThemedText variant="captionSmall" tone="error">
              {t('error.night_snack')}
            </ThemedText>
          ) : null}
        </View>

        <CrossPostPicker selected={crossPostTo} onChange={setCrossPostTo} />

        {error ? (
          <ThemedText variant="bodySmall" tone="error">
            {t(`error.${error}` as TranslationKey)}
          </ThemedText>
        ) : null}
      </ScrollView>

      <View style={[styles.actions, { paddingBottom: bottomPad(insets) }]}>
        {isHot ? (
          // There is no publish button at all for a draft this hot. That is the
          // 「算了啦」 rule from the spec — not a confirmation dialog, no override.
          <ThemedButton
            label={t('compose.whatever')}
            onPress={giveUp}
            size="lg"
            fullWidth
            haptic="success"
          />
        ) : (
          <ThemedButton
            label={t('compose.publish')}
            onPress={() => void publish()}
            size="lg"
            fullWidth
            loading={submitting}
            disabled={!canPublish || categoryBlocked}
          />
        )}
      </View>

      <WhateverCelebration
        visible={celebrating}
        onDone={() => {
          setCelebrating(false);
          router.back();
        }}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.md,
    paddingBottom: Spacing.xs,
  },
  headerSpacer: {
    width: 44,
  },
  content: {
    gap: Spacing.md,
    paddingHorizontal: Spacing.screenPadding,
  },
  input: {
    ...Typography.bodyLarge,
    minHeight: 140,
    paddingTop: Spacing.xs,
  },
  counterRow: {
    alignItems: 'flex-end',
  },
  preview: {
    gap: Spacing.xs,
    borderRadius: Radius.md,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.xs,
  },
  categoryBlock: {
    gap: Spacing.xs,
  },
  actions: {
    paddingHorizontal: Spacing.screenPadding,
    paddingTop: Spacing.sm,
  },
});
