import { useCallback, useState } from "react";
import { Alert, ScrollView, StyleSheet } from "react-native";
import { Stack, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  SettingsRow,
  SettingsSection,
} from "../../components/settings/SettingsList";
import { formatByteSize } from "../../components/settings/formatByteSize";
import { ThemedText } from "../../components/themed";
import { Spacing, bottomPad } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import {
  clearProfileCache,
  clearProfileViewports,
  localProfileKey,
  openAlgorithmDatabase,
} from "../../libs/algorithm";
import { resetLocalAlgorithm } from "../../libs/auth/local-account-state";
import { DEFAULT_CUP_NAME } from "../../libs/cups/store";
import { forgetExplanations } from "../../libs/feed/explanation-store";
import { clearFeedCache } from "../../libs/feed/feed-cache";
import { resetInboxUnread } from "../../libs/inbox/react";
import { invalidateFeed } from "../../libs/feed/use-feed";
import { useI18n, useT } from "../../libs/i18n";
import { cache, clearCache, prefs, viewport } from "../../libs/storage";

export default function StorageScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { language } = useI18n();
  const { theme } = useTheme();
  const [cacheBytes, setCacheBytes] = useState(() => cache.byteSize);
  const [cacheCleared, setCacheCleared] = useState(false);
  const [cacheClearFailed, setCacheClearFailed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [resetting, setResetting] = useState(false);

  useFocusEffect(
    useCallback(() => {
      setCacheBytes(cache.byteSize);
      setCacheCleared(false);
      setCacheClearFailed(false);
    }, []),
  );

  const handleClearCache = async () => {
    if (cacheCleared || clearing) return;
    clearFeedCache();
    clearCache();
    setClearing(true);
    try {
      const profileKey = localProfileKey(prefs);
      clearProfileViewports(viewport, profileKey);
      const db = await openAlgorithmDatabase();
      await clearProfileCache(db, profileKey);
      invalidateFeed();
      setCacheBytes(cache.byteSize);
      setCacheCleared(true);
      setCacheClearFailed(false);
    } catch {
      // The synchronous stores have already been cleared, but SQLite may be
      // temporarily unavailable. Keep the action retryable and do not show a
      // success state for a partial clear.
      setCacheClearFailed(true);
    } finally {
      setClearing(false);
    }
  };

  // 「重置我的演算法」 (§13.3). Explicit confirmation that names what goes and,
  // just as plainly, what stays on the server — then says it again when done.
  const runReset = async () => {
    setResetting(true);
    try {
      const db = await openAlgorithmDatabase();
      await resetLocalAlgorithm(localProfileKey(prefs), {
        cache,
        db,
        defaultCupName: DEFAULT_CUP_NAME,
        prefs,
        viewport,
      });
      forgetExplanations();
      resetInboxUnread();
      invalidateFeed();
      setCacheBytes(cache.byteSize);
      Alert.alert(t("settings.resetAlgorithm.done"));
    } catch {
      Alert.alert(t("settings.resetAlgorithm.failed"));
    } finally {
      setResetting(false);
    }
  };

  const confirmReset = () => {
    if (resetting) return;
    Alert.alert(
      t("settings.resetAlgorithm.confirm.title"),
      t("settings.resetAlgorithm.confirm.body"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("settings.resetAlgorithm.action"),
          style: "destructive",
          onPress: () => void runReset(),
        },
      ],
    );
  };

  return (
    <>
      <Stack.Screen options={{ title: t("settings.storage") }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <ThemedText variant="bodyMedium" tone="secondary">
          {t("settings.storage.subtitle")}
        </ThemedText>
        <SettingsSection title={t("settings.storage")}>
          <SettingsRow
            icon="server-outline"
            label={t("settings.storage.cacheSize")}
            value={formatByteSize(cacheBytes, language)}
          />
          <SettingsRow
            icon="trash-outline"
            iconColor={theme.status.warning}
            label={
              cacheCleared
                ? t("settings.cacheCleared")
                : t("settings.clearCache")
            }
            description={
              cacheClearFailed
                ? t("settings.clearCache.failed")
                : t("settings.clearCache.help")
            }
            disabled={cacheCleared || clearing}
            haptic="warning"
            onPress={handleClearCache}
            trailing="none"
          />
        </SettingsSection>
        <SettingsSection title={t("settings.algorithm")}>
          <SettingsRow
            icon="refresh-outline"
            destructive
            label={t("settings.resetAlgorithm")}
            description={t("settings.resetAlgorithm.help")}
            disabled={resetting}
            haptic="warning"
            onPress={confirmReset}
            trailing="none"
          />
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
