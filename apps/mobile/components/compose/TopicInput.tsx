import { MAX_TOPICS_PER_POST, SUGGESTED_TOPICS, checkTopic } from '@repo/core';
import type { TopicRejection } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { IconSize, Radius, Size, Spacing, Typography } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT, type TranslationKey } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { readableTextOn, ThemedText } from '../themed';

interface TopicInputProps {
  topics: string[];
  onChange: (topics: string[]) => void;
}

/**
 * Adding topics to a draft.
 *
 * Validation runs through `checkTopic` from @repo/core — the same function the
 * API runs on submit — so a tag that is refused here would have been refused
 * there, and the reason shown is the real one rather than a generic message.
 */
export function TopicInput({ topics, onChange }: TopicInputProps) {
  const t = useT();
  const { theme } = useTheme();
  const [draft, setDraft] = useState('');
  const [rejection, setRejection] = useState<TopicRejection | null>(null);

  const full = topics.length >= MAX_TOPICS_PER_POST;

  const add = (raw: string) => {
    if (full) return;

    const checked = checkTopic(raw);
    if (!checked.ok) {
      hapticsBridge.warning();
      setRejection(checked.reason);
      return;
    }
    if (topics.includes(checked.topic)) {
      setDraft('');
      return;
    }

    hapticsBridge.selection();
    setRejection(null);
    setDraft('');
    onChange([...topics, checked.topic]);
  };

  const remove = (topic: string) => {
    hapticsBridge.tap();
    onChange(topics.filter((current) => current !== topic));
  };

  const unused = SUGGESTED_TOPICS.filter((topic) => !topics.includes(topic)).slice(0, 5);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <ThemedText variant="titleSmall" tone="secondary">
          {t('topic.label')}
        </ThemedText>
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('topic.max', { count: MAX_TOPICS_PER_POST })}
        </ThemedText>
      </View>

      {topics.length > 0 ? (
        <View style={styles.chips}>
          {topics.map((topic) => (
            <Pressable
              key={topic}
              onPress={() => remove(topic)}
              accessibilityRole="button"
              accessibilityLabel={t('topic.remove', { topic })}
              style={[styles.selected, { backgroundColor: theme.accent }]}>
              <ThemedText variant="captionSmall" style={{ color: readableTextOn(theme.accent) }}>
                #{topic}
              </ThemedText>
              <Ionicons
                name="close"
                size={IconSize.sm}
                color={readableTextOn(theme.accent)}
              />
            </Pressable>
          ))}
        </View>
      ) : null}

      {!full ? (
        <View style={[styles.field, { borderColor: theme.glassBorder }]}>
          <ThemedText variant="bodyMedium" tone="tertiary">
            #
          </ThemedText>
          <TextInput
            value={draft}
            onChangeText={(next) => {
              setDraft(next);
              setRejection(null);
            }}
            onSubmitEditing={() => add(draft)}
            placeholder={t('topic.placeholder', { count: MAX_TOPICS_PER_POST })}
            placeholderTextColor={theme.text.tertiary}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            style={[styles.input, { color: theme.text.primary }]}
          />
          <Pressable
            onPress={() => add(draft)}
            disabled={!draft.trim()}
            accessibilityRole="button"
            accessibilityLabel={t('topic.add')}
            style={styles.addButton}>
            <Ionicons
              name="add"
              size={IconSize.md}
              color={draft.trim() ? theme.accent : theme.text.tertiary}
            />
          </Pressable>
        </View>
      ) : null}

      {rejection ? (
        <ThemedText variant="captionSmall" tone="error">
          {t(`topic.rejected.${rejection}` as TranslationKey)}
        </ThemedText>
      ) : null}

      {!full && unused.length > 0 ? (
        <View style={styles.chips}>
          {unused.map((topic) => (
            <Pressable
              key={topic}
              onPress={() => add(topic)}
              accessibilityRole="button"
              accessibilityLabel={`#${topic}`}
              style={[styles.suggestion, { borderColor: theme.glassBorder }]}>
              <ThemedText variant="captionSmall" tone="tertiary">
                #{topic}
              </ThemedText>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.xs,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xxs,
  },
  selected: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: Size.minTouchTarget - 8,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
  },
  suggestion: {
    justifyContent: 'center',
    minHeight: Size.minTouchTarget - 8,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
    borderWidth: 1,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xxs,
    minHeight: Size.minTouchTarget,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
    borderWidth: 1,
  },
  input: {
    ...Typography.bodyMedium,
    flex: 1,
    paddingVertical: Spacing.xs,
  },
  addButton: {
    alignItems: 'center',
    justifyContent: 'center',
    width: Size.minTouchTarget,
    height: Size.minTouchTarget,
  },
});
