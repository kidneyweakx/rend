import type { LinkedAccount } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { Stack } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ThemedButton,
  ThemedIconButton,
  ThemedInput,
  ThemedText,
} from '../../components/themed';
import { Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { ApiError, type ApiErrorCode } from '../../libs/api/client';
import { fetchLinkedAccounts, unlinkAccount } from '../../libs/api/xrend';
import { linkMastodonAccount } from '../../libs/auth/link-account';
import { useT } from '../../libs/i18n';

/**
 * 連結的帳號 — accounts elsewhere that xrend may publish to.
 *
 * Two things this screen is careful about. The scope line is shown before
 * anyone taps, because `write:statuses` and nothing else is a promise worth
 * making visible rather than burying in an OAuth consent screen most people
 * scroll past. And disconnecting deletes the token rather than disabling it —
 * a credential nobody can see is worse than no feature.
 */
export default function LinkedAccountsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();

  const [accounts, setAccounts] = useState<LinkedAccount[] | null>(null);
  const [host, setHost] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    inFlight.current = controller;
    fetchLinkedAccounts(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setAccounts(response.accounts);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        // A 404 here means the instance has no redirect URI configured, i.e.
        // the feature is off. An empty list is the honest rendering of that.
        setAccounts([]);
        if (caught instanceof ApiError && caught.code !== 'not_found') {
          setError(t(`error.${caught.code as ApiErrorCode}`));
        }
      });
    return () => controller.abort();
  }, [t]);

  const connect = async () => {
    setBusy(true);
    setError(null);

    const outcome = await linkMastodonAccount(host.trim());
    setBusy(false);

    if (outcome.status === 'linked') {
      setAccounts((current) => [outcome.account, ...(current ?? [])]);
      setHost('');
      return;
    }
    if (outcome.status === 'cancelled') {
      setError(t('links.cancelled'));
      return;
    }
    setError(t('links.failed', { reason: outcome.reason }));
  };

  const disconnect = async (account: LinkedAccount) => {
    setAccounts((current) => current?.filter((entry) => entry.host !== account.host) ?? current);
    try {
      await unlinkAccount(account.host);
    } catch {
      setAccounts((current) => (current ? [account, ...current] : current));
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('links.title') }} />

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('links.subtitle')}
        </ThemedText>

        {accounts === null ? (
          <ThemedText variant="bodyMedium" tone="tertiary">
            {t('common.loading')}
          </ThemedText>
        ) : accounts.length === 0 ? (
          <ThemedText variant="bodyMedium" tone="secondary">
            {t('links.empty')}
          </ThemedText>
        ) : (
          <View style={styles.list}>
            {accounts.map((account) => (
              <View
                key={account.host}
                style={[
                  styles.row,
                  { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder },
                ]}>
                <View style={styles.rowText}>
                  <ThemedText variant="bodyMedium" numberOfLines={1}>
                    {account.handle}
                  </ThemedText>
                  {account.name ? (
                    <ThemedText variant="captionSmall" tone="tertiary" numberOfLines={1}>
                      {account.name}
                    </ThemedText>
                  ) : null}
                </View>
                <ThemedIconButton
                  accessibilityLabel={t('links.remove', { handle: account.handle })}
                  haptic="warning"
                  icon={(color, size) => <Ionicons name="close" size={size} color={color} />}
                  onPress={() => void disconnect(account)}
                />
              </View>
            ))}
          </View>
        )}

        <View style={styles.form}>
          <ThemedText variant="titleSmall" tone="secondary">
            {t('links.add')}
          </ThemedText>
          {/* Said before anyone taps, not buried in the consent screen. */}
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('links.scope')}
          </ThemedText>
          <ThemedInput
            value={host}
            onChangeText={setHost}
            placeholder={t('links.hostPlaceholder')}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <ThemedButton
            label={busy ? t('links.connecting') : t('links.connect')}
            loading={busy}
            disabled={busy || host.trim().length < 3}
            onPress={() => void connect()}
            fullWidth
          />
          {/* Stated rather than discovered at the last step of an OAuth flow. */}
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('links.unsupported')}
          </ThemedText>
        </View>

        {error ? (
          <ThemedText variant="bodyMedium" tone="error">
            {error}
          </ThemedText>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { gap: Spacing.lg, padding: Spacing.screenPadding },
  list: { gap: Spacing.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    minHeight: Size.minTouchTarget,
    paddingLeft: Spacing.md,
    paddingRight: Spacing.xxs,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flex: 1, gap: Spacing.xxs, paddingVertical: Spacing.xs },
  form: { gap: Spacing.xs },
});
