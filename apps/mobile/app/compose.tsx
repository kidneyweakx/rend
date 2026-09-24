import {
  AI_QUOTA_TIMEZONE,
  POST_MAX_LENGTH,
  allowedCategoriesAt,
  isNightSnackTime,
  soften,
  type PostCategory,
} from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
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
import { createPost } from '../libs/api/xrend';
import { useSession } from '../libs/auth/use-session';
import { readFeedSync } from '../libs/feed/feed-cache';
import { invalidateFeed } from '../libs/feed/use-feed';
import { formatDate } from '../libs/format';
import { useI18n, useT, type TranslationKey } from '../libs/i18n';
import { cache, readJson, readString, writeJson, writeString } from '../libs/storage';
import { CACHE_KEYS } from '../libs/storage/keys';
import * as v from 'valibot';
import { TopicInput } from '../components/compose/TopicInput';
import { aiButtonState } from '../libs/subscription/ai-rewrite';
import { useAiRewrite } from '../libs/subscription/use-ai-rewrite';

/** A stored draft from an older build could be anything; validate it back in. */
const DraftTopicsSchema = v.array(v.string());

export default function ComposeScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { language } = useI18n();
  const session = useSession();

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

  // 「用 AI 再軟一次」 (spec §3.3). The live preview above stays the rules
  // engine; an AI rewrite replaces it only after the author presses the button,
  // only for the exact draft it was made from, and it is exactly the text the
  // server will store — the token sent with the post vouches for it.
  const ai = useAiRewrite(draft, session?.userId ?? null);
  const preview = ai.rewrite
    ? { text: ai.rewrite.text, changes: ai.rewrite.changes, engine: 'gemini-flash' as const }
    : local;

  const trimmed = draft.trim();
  const remaining = POST_MAX_LENGTH - draft.length;
  // The gate reads the *original* draft's heat, never a rewrite's — exactly
  // like the server (invariant B3). An AI rewrite cannot turn 「算了啦」 into
  // a publish button.
  const isHot = local.heat.level === 'hot';
  const canPublish = trimmed.length > 0 && remaining >= 0 && !isHot;
  const categoryBlocked = !allowed.includes(category);
  const aiButton = aiButtonState({
    quota: ai.state.quota,
    heatLevel: local.heat.level,
    hasText: trimmed.length > 0,
    overLimit: remaining < 0,
    applied: ai.rewrite !== null,
    now: Date.now(),
  });

  const changeDraft = (next: string) => {
    setDraft(next);
    // Any edit drops an AI rewrite: its token covers the exact text.
    ai.edited(next);
  };

  useEffect(() => {
    writeString(cache, CACHE_KEYS.draft, draft || null);
  }, [draft]);

  useEffect(() => {
    writeString(cache, CACHE_KEYS.draftCategory, category);
  }, [category]);

  useEffect(() => {
    writeJson(cache, CACHE_KEYS.draftTopics, topics);
  }, [topics]);

  const publish = async () => {
    if (!canPublish || submitting) return;
    // An AI preview whose token has lapsed would publish as rules under an AI
    // label. The hook has already flipped the preview back; let the author see
    // what will actually be stored before it goes.
    const ticket = ai.tokenForPublish();
    if (ticket.kind === 'expired') return;

    setSubmitting(true);
    setError(null);

    try {
      await createPost({
        text: draft,
        category,
        keepOriginal: true,
        topics,
        crossPostTo,
        ...(ticket.kind === 'token' ? { softenToken: ticket.token } : {}),
      });
      ai.reset();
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
    ai.reset();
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
          onChangeText={changeDraft}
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

        {ai.rewrite || preview.changes.length > 0 ? (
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

        {aiButton.kind !== 'hidden' ? (
          <View style={styles.aiBlock}>
            <ThemedButton
              variant="secondary"
              label={
                aiButton.kind === 'ready' && aiButton.remaining !== null
                  ? t('compose.ai.buttonWithCount', { count: aiButton.remaining })
                  : t('compose.ai.button')
              }
              onPress={ai.request}
              loading={ai.pending}
              // Out of free softens: drawn, disabled, and explained. Publishing
              // is untouched — the rules preview above is what goes out.
              disabled={aiButton.kind === 'exhausted'}
              fullWidth
            />
            {aiButton.kind === 'exhausted' ? (
              <ThemedText variant="captionSmall" tone="tertiary">
                {t('compose.ai.exhausted', {
                  date: formatDate(aiButton.resetsAt, language, AI_QUOTA_TIMEZONE),
                })}
              </ThemedText>
            ) : null}
          </View>
        ) : null}

        {ai.rewrite ? (
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('compose.ai.applied')}
          </ThemedText>
        ) : ai.state.notice ? (
          <ThemedText variant="captionSmall" tone="secondary">
            {t(`compose.ai.notice.${ai.state.notice}`)}
          </ThemedText>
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
            // Not while an AI rewrite is on its way: pressing publish then
            // would send the rules version the author just asked to replace.
            disabled={!canPublish || categoryBlocked || ai.pending}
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
  aiBlock: {
    gap: Spacing.xs,
  },
  actions: {
    paddingHorizontal: Spacing.screenPadding,
    paddingTop: Spacing.sm,
  },
});
