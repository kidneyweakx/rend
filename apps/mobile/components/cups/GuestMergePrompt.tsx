import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useMMKVString } from "react-native-mmkv";
import { useEffect, useMemo } from "react";
import { Radius, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { openAlgorithmDatabase } from "../../libs/algorithm";
import {
  executeGuestMerge,
  mergeGuestInfoSubscriptions,
  planGuestMerge,
  type GuestMergePlan,
} from "../../libs/cups/guest-merge";
import { useSession } from "../../libs/auth/use-session";
import {
  clearPendingGuestMerge,
  readPendingGuestMergeSync,
} from "../../libs/api/session";
import { prefs } from "../../libs/storage";
import { PREF_KEYS } from "../../libs/storage/keys";
import { useT } from "../../libs/i18n";
import { ThemedButton, ThemedText } from "../themed";

export function GuestMergePrompt() {
  const { theme } = useTheme();
  const t = useT();
  const session = useSession();
  const [pendingRaw] = useMMKVString(PREF_KEYS.guestMergePending, prefs);
  const plan = useMemo<GuestMergePlan | null>(() => {
    if (!session || !pendingRaw) return null;
    const pending = readPendingGuestMergeSync();
    if (!pending) return null;
    return planGuestMerge(
      prefs,
      pending.sourceProfileKey,
      pending.targetProfileKey,
    );
  }, [pendingRaw, session]);

  useEffect(() => {
    if (!session || !pendingRaw || !plan || plan.kind === "ready") return;
    // A target that already has declarations, or a malformed/removed guest
    // namespace, cannot be merged safely. Drop the one-time prompt rather than
    // leaving an invisible pending flag behind forever.
    clearPendingGuestMerge();
  }, [pendingRaw, plan, session]);

  if (plan === null || plan.kind !== "ready") return null;

  return (
    <Modal transparent visible animationType="fade" onRequestClose={clearPendingGuestMerge}>
      <View style={styles.overlay}>
        <View style={[styles.card, { backgroundColor: theme.background.secondary }]}>
          <ThemedText variant="headlineMedium">{t("auth.guestMerge.title")}</ThemedText>
          <ThemedText variant="bodyMedium" tone="secondary">
            {t("auth.guestMerge.body", { cups: plan.cupNames.join("、") })}
          </ThemedText>
          {/* Named, not counted — same reason as the cups: on a shared tablet
              the person signing in has to recognise these as theirs. */}
          {plan.sourceLabels.length > 0 ? (
            <ThemedText variant="bodySmall" tone="secondary">
              {t("auth.guestMerge.sources", { sources: plan.sourceLabels.join("、") })}
            </ThemedText>
          ) : null}
          <ThemedButton
            label={t("auth.guestMerge.merge")}
            onPress={() => {
              const result = executeGuestMerge(prefs, plan);
              if (result.kind !== "merged") return;
              clearPendingGuestMerge();
              // The SQLite half; see `mergeGuestInfoSubscriptions` for why a
              // failure here leaves the bells off rather than half-moved.
              void openAlgorithmDatabase()
                .then((db) => mergeGuestInfoSubscriptions(db, result))
                .catch(() => undefined);
            }}
            fullWidth
          />
          <Pressable
            accessibilityRole="button"
            onPress={clearPendingGuestMerge}
            style={styles.keep}
          >
            <ThemedText variant="titleSmall" tone="secondary">
              {t("auth.guestMerge.keepSeparate")}
            </ThemedText>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.35)",
    flex: 1,
    justifyContent: "center",
    padding: Spacing.xl,
  },
  card: {
    gap: Spacing.md,
    width: "100%",
    padding: Spacing.xl,
    borderRadius: Radius.card,
  },
  keep: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
});
