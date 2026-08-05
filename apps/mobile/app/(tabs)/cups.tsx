import { Alert, ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { addCup, removeCup, renameCup, reorderCups } from "@repo/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CupEditor } from "../../components/cups/CupEditor";
import { CupNameSheet } from "../../components/cups/CupNameSheet";
import { ThemedText } from "../../components/themed";
import { Spacing, tabBarBottomPad } from "../../constants/DesignSystem";
import { useCups } from "../../libs/cups";
import { readAvoidRulesSync } from "../../libs/cups/store";
import { prefs } from "../../libs/storage";
import { useT } from "../../libs/i18n";

function newCupId(): string {
  const randomUUID = (
    globalThis as { crypto?: { randomUUID?: () => string } }
  ).crypto?.randomUUID?.();
  return `cup_${randomUUID?.replace(/-/g, "") ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
}

export default function CupsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { profileKey, save, selectCup, state } = useCups();
  const [selectedCupId, setSelectedCupId] = useState(state.activeCupId);
  const [nameSheet, setNameSheet] = useState<"add" | null>(null);

  useEffect(() => {
    if (state.cups.some((cup) => cup.id === selectedCupId)) return;
    setSelectedCupId(state.activeCupId);
  }, [selectedCupId, state]);

  const cup =
    state.cups.find((candidate) => candidate.id === selectedCupId) ??
    state.cups.find((candidate) => candidate.id === state.activeCupId) ??
    state.cups[0];
  const avoids = useMemo(
    () => readAvoidRulesSync(prefs, profileKey),
    [profileKey],
  );

  const openAdd = useCallback(() => {
    if (state.cups.length >= 2) {
      Alert.alert(t("cups.limit"));
      return;
    }
    setNameSheet("add");
  }, [state.cups.length, t]);

  if (!cup) return null;

  const select = (cupId: string) => {
    setSelectedCupId(cupId);
    selectCup(cupId);
  };

  const saveName = (name: string) => {
    const result = addCup(state, { id: newCupId(), name, now: Date.now() });
    if (result.kind !== "added") {
      Alert.alert(t("cups.rename.invalid"));
      return;
    }
    const next = { ...result.state, activeCupId: result.cup.id };
    save(next);
    setSelectedCupId(result.cup.id);
    setNameSheet(null);
  };

  const renameSelectedCup = (name: string) => {
    const result = renameCup(cup, name);
    if (result.kind !== "renamed") {
      Alert.alert(t("cups.rename.invalid"));
      return false;
    }
    save({
      ...state,
      cups: state.cups.map((candidate) =>
        candidate.id === cup.id ? result.cup : candidate,
      ),
    });
    return true;
  };

  const deleteCup = () => {
    if (state.cups.length === 1) {
      Alert.alert(t("cups.delete.only"));
      return;
    }
    Alert.alert(
      t("cups.delete"),
      t("cups.delete.confirm", { name: cup.name }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("cups.delete"),
          style: "destructive",
          onPress: () => {
            const result = removeCup(state, cup.id);
            if (result.kind !== "removed") return;
            save(result.state);
            setSelectedCupId(result.state.activeCupId);
          },
        },
      ],
    );
  };

  const moveCup = (direction: "down" | "up") => {
    const ordered = state.cups
      .slice()
      .sort((left, right) => left.order - right.order);
    const index = ordered.findIndex((candidate) => candidate.id === cup.id);
    const target = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= ordered.length) return;
    const ids = ordered.map((candidate) => candidate.id);
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    const result = reorderCups(state, ids);
    if (result.kind === "reordered") save(result.state);
  };

  return (
    <>
      <ScrollView
        contentContainerStyle={{
          paddingBottom: tabBarBottomPad(insets) + Spacing.xl,
        }}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
      >
        <ThemedText variant="headlineLarge" style={styles.title}>
          {t("cups.title")}
        </ThemedText>
        <ThemedText
          variant="bodyMedium"
          tone="secondary"
          style={styles.subtitle}
        >
          {t("cups.subtitle")}
        </ThemedText>
        <CupEditor
          avoids={avoids}
          cup={cup}
          cupsState={state}
          onAdd={openAdd}
          onDelete={deleteCup}
          onMove={moveCup}
          onRename={renameSelectedCup}
          onSaveState={save}
          onSelectCup={select}
          profileKey={profileKey}
        />
      </ScrollView>

      <CupNameSheet
        initialValue=""
        onCancel={() => setNameSheet(null)}
        onSubmit={saveName}
        title={t("cups.add")}
        visible={nameSheet !== null}
      />
    </>
  );
}

const styles = StyleSheet.create({
  title: {
    paddingHorizontal: Spacing.screenPadding,
    paddingTop: Spacing.xl,
  },
  subtitle: {
    paddingHorizontal: Spacing.screenPadding,
    paddingTop: Spacing.xs,
    paddingBottom: Spacing.lg,
  },
});
