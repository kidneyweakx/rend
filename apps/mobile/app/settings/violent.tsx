import { Stack } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SettingsSwitchRow } from '../../components/settings/SettingsList';
import { ThemedSurface, ThemedText } from '../../components/themed';
import { Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { setViolentMode as setViolentModeOnServer } from '../../libs/api/xrend';
import { useT } from '../../libs/i18n';

/**
 * 暴力模式.
 *
 * The one switch in the app that turns a rule off — and only half of one. It
 * changes what this account can *see*: the fediverse imports arrive uncooled
 * instead of being refused, and become visible here and nowhere else.
 *
 * What it deliberately leaves alone is listed on the screen itself, not just in
 * a comment, because the difference is the whole reason this is allowed to
 * exist. Per spec.md §3.1, 「繞過降溫器」 is on the do-not-sell list; a mode that
 * let somebody publish past 「算了啦」 or opt out of 宵夜模式 would be selling
 * exactly that. Reading uncooled content in your own app, in red, is not the
 * same thing — nobody else's screen changes.
 */
export default function ViolentModeScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme, violentMode, setViolentMode } = useTheme();

  const [rawPosts, setRawPosts] = useState<number | null>(null);
  const [counted, setCounted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const toggle = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    // Repaint first: the server call is what makes it true, but waiting for it
    // would leave the switch visibly lagging the tap.
    setViolentMode(enabled);

    try {
      const response = await setViolentModeOnServer(enabled);
      setRawPosts(response.rawPosts);
      setCounted(enabled);
    } catch {
      // Put it back. A red app whose feed is still filtered would be the app
      // telling you something that is not true.
      setViolentMode(!enabled);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('violent.title') }} />

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <ThemedText variant="bodyMedium" tone="secondary">
          {t('violent.subtitle')}
        </ThemedText>

        <SettingsSwitchRow
          icon="flame-outline"
          label={t('violent.toggle')}
          description={violentMode ? t('violent.on') : t('violent.off')}
          value={violentMode}
          onValueChange={(next) => void toggle(next)}
        />

        {/* The label the user asked for. It is a statement about the future, not
            a paywall pretending to be one — the switch above works today. */}
        <ThemedText variant="captionSmall" tone="tertiary">
          {t('violent.future')}
        </ThemedText>

        {failed ? (
          <ThemedText variant="bodySmall" tone="error">
            {t('violent.failed')}
          </ThemedText>
        ) : null}

        {/* Only after a real count came back. The nullable branch remains for
            compatibility with older servers; D1-backed servers return an exact
            total, including zero. */}
        {counted && violentMode ? (
          <ThemedText variant="captionSmall" tone="tertiary">
            {rawPosts === null
              ? t('violent.rawPosts.unknown')
              : rawPosts === 0
                ? t('violent.rawPosts.none')
                : t('violent.rawPosts', { count: rawPosts })}
          </ThemedText>
        ) : null}

        <ThemedSurface variant="sunken" padded style={styles.note}>
          <ThemedText variant="titleSmall">{t('violent.notChanged')}</ThemedText>
          <ThemedText variant="bodySmall" tone="secondary">
            {t('violent.notChanged.body')}
          </ThemedText>
        </ThemedSurface>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { gap: Spacing.md, padding: Spacing.screenPadding },
  note: { gap: Spacing.xs },
});
