import { formatSource, parseSourceId, type AvoidRule, type AvoidRuleKind } from "@repo/core";
import { Stack } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SettingsRow, SettingsSection } from "../../components/settings/SettingsList";
import { SwipeToRemove } from "../../components/settings/SwipeToRemove";
import { ThemedButton, ThemedInput, ThemedSurface, ThemedText } from "../../components/themed";
import { Spacing, bottomPad } from "../../constants/DesignSystem";
import { openAlgorithmDatabase } from "../../libs/algorithm";
import { readKnownAuthorHandles } from "../../libs/algorithm/author-handles";
import { addAvoidRule, removeAvoidRule, useAvoidRules } from "../../libs/cups";
import { readSuspendedAvoids } from "../../libs/feed/explanation-store";
import { invalidateFeed } from "../../libs/feed/use-feed";
import { useT, type TranslationKey } from "../../libs/i18n";
import { hapticsBridge } from "../../modules/haptics/hapticsBridge";

/**
 * 避雷 management (§7.3): list, add, remove. Device-global — every cup — and
 * said so at the top rather than discovered later.
 *
 * Semantic avoids carry an honest status. They only run when the on-device
 * model can judge the batch; when it cannot, they are 暫停 and filter nothing,
 * and the row says that instead of implying the content is being kept out.
 */
export default function AvoidsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { avoids, profileKey, save } = useAvoidRules();
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState<"keyword" | "semantic">("keyword");
  const [error, setError] = useState<string | null>(null);
  const [handles, setHandles] = useState<ReadonlyMap<string, string>>(new Map());
  const suspended = readSuspendedAvoids(profileKey);

  const authorIds = useMemo(
    () => avoids.filter((rule) => rule.kind === "author").map((rule) => rule.target),
    // Keyed by content, not identity: `avoids` is re-read every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(avoids)],
  );

  useEffect(() => {
    if (authorIds.length === 0) return;
    let cancelled = false;
    void openAlgorithmDatabase()
      .then((db) => readKnownAuthorHandles(db, profileKey, authorIds))
      .then((found) => {
        if (!cancelled) setHandles(found);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authorIds, profileKey]);

  const persist = (next: readonly AvoidRule[]) => {
    save(next);
    // The feed reranks on its next focus; a changed avoid list is a local
    // config change and never a reason to sync.
    invalidateFeed();
  };

  const add = () => {
    const result = addAvoidRule(avoids, {
      id: `avoid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`,
      kind,
      now: Date.now(),
      target,
    });
    if (result.kind === "invalid") {
      setError(t("avoids.add.invalid"));
      return;
    }
    if (result.kind === "duplicate") {
      setError(t("avoids.add.duplicate"));
      return;
    }
    hapticsBridge.warning();
    persist(result.avoids);
    setTarget("");
    setError(null);
  };

  const remove = (rule: AvoidRule) => {
    Alert.alert(t("avoids.remove.label", { target: display(rule) }), undefined, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("avoids.remove"),
        style: "destructive",
        onPress: () => persist(removeAvoidRule(avoids, rule.id)),
      },
    ]);
  };

  const display = (rule: AvoidRule): string => {
    if (rule.kind === "source") {
      const ref = parseSourceId(rule.target);
      return ref ? formatSource(ref) : rule.target;
    }
    return rule.target;
  };

  const status = (rule: AvoidRule): string | undefined => {
    if (rule.kind === "author") {
      const handle = handles.get(rule.target);
      return handle ? t("avoids.author.seenAs", { handle }) : undefined;
    }
    if (rule.kind !== "semantic") return undefined;
    if (suspended === null) return t("avoids.semantic.unknown");
    return suspended.has(rule.id) ? t("avoids.semantic.suspended") : t("avoids.semantic.active");
  };

  return (
    <>
      <Stack.Screen options={{ title: t("avoids.title") }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.content, { paddingBottom: bottomPad(insets) + Spacing.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        <ThemedText variant="bodyMedium" tone="secondary">
          {t("avoids.subtitle")}
        </ThemedText>

        {avoids.length === 0 ? (
          <ThemedText variant="bodySmall" tone="secondary">
            {t("avoids.empty")}
          </ThemedText>
        ) : (
          <SettingsSection title={t("avoids.title")}>
            {avoids.map((rule) => (
              <SwipeToRemove key={rule.id} label={t("avoids.remove")} onRemove={() => remove(rule)}>
                <SettingsRow
                  icon={ICONS[rule.kind]}
                  label={display(rule)}
                  description={status(rule)}
                  value={t(`avoids.kind.${rule.kind}` as TranslationKey)}
                  onPress={() => remove(rule)}
                  trailing="none"
                />
              </SwipeToRemove>
            ))}
          </SettingsSection>
        )}

        <ThemedSurface variant="card" padded style={styles.form}>
          <ThemedText variant="titleMedium">{t("avoids.add.title")}</ThemedText>
          <View style={styles.kinds}>
            {(["keyword", "semantic"] as const).map((value) => (
              <View key={value} style={styles.kind}>
                <ThemedButton
                  accessibilityLabel={t(`avoids.kind.${value}` as TranslationKey)}
                  haptic="selection"
                  label={t(`avoids.kind.${value}` as TranslationKey)}
                  onPress={() => setKind(value)}
                  size="sm"
                  variant={kind === value ? "primary" : "secondary"}
                  fullWidth
                />
              </View>
            ))}
          </View>
          {kind === "semantic" ? (
            <ThemedText variant="caption" tone="tertiary">
              {t("avoids.semantic.help")}
            </ThemedText>
          ) : null}
          <ThemedInput
            error={error ?? undefined}
            label={t("avoids.add.target")}
            maxLength={64}
            onChangeText={(value) => {
              setTarget(value);
              setError(null);
            }}
            onSubmitEditing={add}
            placeholder={t("avoids.add.placeholder")}
            value={target}
          />
          <ThemedButton
            disabled={target.trim().length === 0}
            haptic="none"
            label={t("avoids.add.action")}
            onPress={add}
            fullWidth
          />
        </ThemedSurface>
      </ScrollView>
    </>
  );
}

const ICONS: Record<AvoidRuleKind, "text-outline" | "sparkles-outline" | "person-outline" | "planet-outline"> = {
  author: "person-outline",
  keyword: "text-outline",
  semantic: "sparkles-outline",
  source: "planet-outline",
};

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  form: {
    gap: Spacing.sm,
  },
  kinds: {
    flexDirection: "row",
    gap: Spacing.xs,
  },
  kind: {
    flex: 1,
  },
});
