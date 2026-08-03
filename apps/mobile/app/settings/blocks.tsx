import type { BlockedUser } from '@repo/core';
import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SettingsRow, SettingsSection } from '../../components/settings/SettingsList';
import { ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchBlocks, unblockAuthor } from '../../libs/api/xrend';
import { useT, type TranslationKey } from '../../libs/i18n';

/**
 * Who you have blocked, and the way back.
 *
 * Blocking has to be reversible and visible — a block list you cannot inspect
 * is indistinguishable from posts quietly going missing.
 */
export default function BlocksScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();

  const [blocked, setBlocked] = useState<BlockedUser[] | null>(null);
  const [error, setError] = useState<ApiErrorCode | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setBlocked((await fetchBlocks(signal)).blocked);
      setError(null);
    } catch (caught) {
      if (signal?.aborted) return;
      setError(caught instanceof ApiError ? caught.code : 'unknown');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <>
      <Stack.Screen options={{ title: t('blocks.title'), headerBackTitle: t('common.back') }} />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}>
        {error ? (
          <ThemedText variant="bodyMedium" tone="error">
            {t(`error.${error}` as TranslationKey)}
          </ThemedText>
        ) : null}

        <SettingsSection title={t('blocks.title')}>
          {blocked === null ? (
            <SettingsRow icon="hourglass-outline" label={t('common.loading')} trailing="none" />
          ) : blocked.length === 0 ? (
            <SettingsRow icon="happy-outline" label={t('blocks.empty')} trailing="none" />
          ) : (
            blocked.map((user) => (
              <SettingsRow
                key={user.userId}
                icon="person-remove-outline"
                label={user.handle}
                value={t('blocks.unblock')}
                trailing="none"
                onPress={() => {
                  void (async () => {
                    // Optimistic only in the sense that the row disappears; the
                    // reload right after is what makes it true.
                    await unblockAuthor(user.userId).catch(() => undefined);
                    await load();
                  })();
                }}
              />
            ))
          )}
        </SettingsSection>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
});
