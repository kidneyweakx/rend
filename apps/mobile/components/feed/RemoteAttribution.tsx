import type { RemoteOrigin } from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { memo } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { IconSize, Radius, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';
import { ThemedText } from '../themed';

/**
 * The strip on a post that arrived over ActivityPub.
 *
 * Non-negotiable on any federated post: xrend cooled somebody else's sentence, so
 * the card has to say where it came from and put the canonical original one tap
 * away. A remote post that looked native would be passing off an edited version
 * of someone's writing as a xrend post.
 */
function RemoteAttributionComponent({
  remote,
  deviceFetched = false,
}: {
  remote: RemoteOrigin;
  /** Fetched by this phone rather than by xrend — the strip says so. */
  deviceFetched?: boolean;
}) {
  const t = useT();
  const { theme } = useTheme();

  return (
    <Pressable
      onPress={() => {
        hapticsBridge.tap();
        void Linking.openURL(remote.url).catch(() => undefined);
      }}
      accessibilityRole="link"
      accessibilityLabel={t('post.openOriginal')}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: theme.background.tertiary, opacity: pressed ? 0.75 : 1 },
      ]}>
      <Ionicons name="planet-outline" size={IconSize.sm} color={theme.text.tertiary} />
      <View style={styles.copy}>
        <ThemedText variant="captionSmall" tone="secondary" numberOfLines={1}>
          {t(deviceFetched ? 'post.remote.device' : 'post.remote', { host: remote.host })}
        </ThemedText>
      </View>
      <Ionicons name="open-outline" size={IconSize.sm} color={theme.text.tertiary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    minHeight: 36,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
  },
  copy: {
    flex: 1,
  },
});

export const RemoteAttribution = memo(RemoteAttributionComponent);
