import type { LinkedAccount } from '@repo/core';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Spacing } from '../../constants/DesignSystem';
import { ApiError } from '../../libs/api/client';
import { fetchLinkedAccounts } from '../../libs/api/xrend';
import { useT } from '../../libs/i18n';
import { ThemedButton, ThemedText } from '../themed';

/**
 * 順便發到 — which linked accounts this post also goes to.
 *
 * Per-post and opt-in, starting off every time. A standing "always mirror me"
 * setting would keep publishing somewhere on your behalf long after you stopped
 * thinking about it, which is the kind of thing xrend is supposed to be the
 * opposite of.
 *
 * Renders nothing at all when there are no linked accounts — including when the
 * instance has linking switched off, where the request 404s. An empty section
 * header over an empty row would advertise a feature that is not there.
 */
export function CrossPostPicker({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (hosts: string[]) => void;
}) {
  const t = useT();
  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    fetchLinkedAccounts(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setAccounts(response.accounts);
      })
      // A 404 is "linking is off on this instance"; anything else is a network
      // blip. Either way the honest render is no section, not an error banner
      // on a screen whose job is composing a post.
      .catch((error: unknown) => {
        if (!(error instanceof ApiError)) return;
      });
    return () => controller.abort();
  }, []);

  if (accounts.length === 0) return null;

  return (
    <View style={styles.block}>
      <ThemedText variant="titleSmall" tone="secondary">
        {t('compose.crossPost')}
      </ThemedText>
      {/* The promise that matters: what leaves here is the cooled text. */}
      <ThemedText variant="captionSmall" tone="tertiary">
        {t('compose.crossPost.help')}
      </ThemedText>

      <View style={styles.row}>
        {accounts.map((account) => {
          const on = selected.includes(account.host);
          return (
            <ThemedButton
              key={account.host}
              size="sm"
              variant={on ? 'primary' : 'secondary'}
              haptic="selection"
              label={account.handle}
              onPress={() =>
                onChange(
                  on
                    ? selected.filter((host) => host !== account.host)
                    : [...selected, account.host]
                )
              }
            />
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: Spacing.xs },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
});
