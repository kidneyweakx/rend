import { Ionicons } from "@expo/vector-icons";
import {
  Alert,
  Modal,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import {
  addTopping,
  applyRecipe,
  ICE_LEVELS,
  MAX_TOPPINGS_PER_CUP,
  replaceTopping,
  removeTopping,
  setIce,
  setSweetness,
  setToppingStrength,
  SWEETNESS_LEVELS,
  type Cup,
  type CupsState,
  type IceLevel,
  type RecipeDraft,
  type Topping,
  type ToppingFormatTarget,
  type ToppingKind,
  type ToppingStrength,
} from "@repo/core";
import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { cache } from "../../libs/storage";
import {
  clearRecipeDraftSync,
  recipeDraftEqualsCup,
  recipeDraftFromCup,
  readRecipeDraftSync,
  writeRecipeDraftSync,
} from "../../libs/cups/draft";
import { useCupPreview } from "../../libs/cups/preview";
import type { CupPreviewState } from "../../libs/cups/preview";
import { FeedModelFallback } from "../feed/FeedStates";
import { SettingsSwitchRow } from "../settings/SettingsList";
import {
  infoSubscriptionKey,
  useInfoSubscriptions,
} from "../../libs/inbox/react";
import { OsAlertSwitch } from "../push/OsAlertSwitch";
import { CupVisual } from "./CupVisual";
import { IceGlyph, MiniCup, SugarGlyph, ToppingIcon } from "./art/Glyphs";
import { teaPalette, type TeaPalette } from "./art/palette";
import { CupSwitcher } from "./CupSwitcher";
import { CupNameSheet } from "./CupNameSheet";
import {
  Motion,
  Radius,
  Shadow,
  Size,
  Spacing,
} from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { useT, type TranslationKey } from "../../libs/i18n";
import {
  recipeToppingSuggestions,
  type ToppingSuggestion,
} from "../../libs/cups/suggestions";
import {
  ThemedButton,
  ThemedInput,
  ThemedSurface,
  ThemedText,
} from "../themed";

export interface CupEditorProps {
  avoids: readonly import("@repo/core").AvoidRule[];
  cup: Cup;
  cupsState: CupsState;
  onAdd?: () => void;
  onDelete: () => void;
  onMove: (direction: "down" | "up") => void;
  onRename: (name: string) => boolean;
  onSaveState: (state: CupsState) => void;
  onSelectCup: (cupId: string) => void;
  profileKey: string;
}

interface ReplacementRequest {
  topping: Topping;
}

function localId(prefix: string): string {
  const randomUUID = (
    globalThis as { crypto?: { randomUUID?: () => string } }
  ).crypto?.randomUUID?.();
  return `${prefix}_${randomUUID?.replace(/-/g, "") ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
}

export function CupEditor({
  avoids,
  cup,
  cupsState,
  onAdd,
  onDelete,
  onMove,
  onRename,
  onSaveState,
  onSelectCup,
  profileKey,
}: CupEditorProps) {
  const { theme, isDark } = useTheme();
  const palette = useMemo(() => teaPalette(theme, isDark), [theme, isDark]);
  const t = useT();
  const router = useRouter();
  const navigation = useNavigation();
  const reducedMotion = useReducedMotion();
  const [feedbackToken, setFeedbackToken] = useState(0);
  const [draft, setDraft] = useState<RecipeDraft>(() => {
    return (
      readRecipeDraftSync(cache, profileKey, cup.id) ?? recipeDraftFromCup(cup)
    );
  });
  const [recoveryAvailable, setRecoveryAvailable] = useState(() => {
    const saved = readRecipeDraftSync(cache, profileKey, cup.id);
    return saved !== null && !recipeDraftEqualsCup(saved, cup);
  });
  const [editingToppingId, setEditingToppingId] = useState<string | null>(null);
  const [addVisible, setAddVisible] = useState(false);
  const [replaceRequest, setReplaceRequest] =
    useState<ReplacementRequest | null>(null);
  const [renameVisible, setRenameVisible] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const info = useInfoSubscriptions(profileKey);

  useEffect(() => {
    const saved = readRecipeDraftSync(cache, profileKey, cup.id);
    setDraft(saved ?? recipeDraftFromCup(cup));
    setRecoveryAvailable(saved !== null && !recipeDraftEqualsCup(saved, cup));
    setSaveError(false);
  }, [cup.id, cup.revision, profileKey]);

  const previewCup = useMemo(
    () => ({
      ...cup,
      ice: draft.ice,
      sweetness: draft.sweetness,
      toppings: draft.toppings,
    }),
    [cup, draft],
  );
  const preview = useCupPreview(previewCup, avoids);
  const editingTopping = draft.toppings.find(
    (topping) => topping.id === editingToppingId,
  );
  const hasUnsavedChanges = !recipeDraftEqualsCup(draft, cup);
  const toppingSuggestions = useMemo(
    () =>
      recipeToppingSuggestions(
        preview.kind === "ready" ? preview.posts : [],
        draft.toppings,
      ),
    [draft.toppings, preview],
  );
  const sweetnessLabel = t(
    `cups.sweetness.${draft.sweetness}` as TranslationKey,
  );
  const iceLabel = t(`cups.ice.${draft.ice}` as TranslationKey);
  const toppingSummary =
    draft.toppings.length > 0
      ? draft.toppings.map((topping) => topping.label).join("、")
      : t("cups.summary.empty");
  const recipeSummary = t("cups.summary.value", {
    sweetness: sweetnessLabel,
    ice: iceLabel,
    toppings: toppingSummary,
  });


  const saveDraft = useCallback(
    (next: RecipeDraft) => {
      writeRecipeDraftSync(cache, profileKey, cup.id, next);
      setDraft(next);
    },
    [cup.id, profileKey],
  );

  const updateDraftCup = useCallback(
    (nextCup: Cup) => {
      saveDraft({
        ice: nextCup.ice,
        sweetness: nextCup.sweetness,
        toppings: nextCup.toppings,
      });
    },
    [saveDraft],
  );

  const apply = (): boolean => {
    const result = applyRecipe(cup, draft, Date.now());
    if (result.kind !== "applied") {
      setSaveError(true);
      return false;
    }
    try {
      onSaveState({
        ...cupsState,
        cups: cupsState.cups.map((candidate) =>
          candidate.id === cup.id ? result.cup : candidate,
        ),
      });
      clearRecipeDraftSync(cache, profileKey, cup.id);
      setDraft(recipeDraftFromCup(result.cup));
      setRecoveryAvailable(false);
      setSaveError(false);
      setFeedbackToken((value) => value + 1);
      return true;
    } catch {
      setSaveError(true);
      return false;
    }
  };

  const discardDraft = () => {
    clearRecipeDraftSync(cache, profileKey, cup.id);
    setDraft(recipeDraftFromCup(cup));
    setRecoveryAvailable(false);
  };

  /**
   * §8.5: leaving with changes offers 「搖好」 and 「不要這次調整」 — never a
   * silent apply and never a silent drop. `then` runs after either choice;
   * cancelling (the third button) keeps the draft and stays put.
   */
  const promptUnsaved = (then?: () => void, { canStay = true } = {}) => {
    Alert.alert(t("cups.draft.unsaved.title"), t("cups.draft.unsaved.body"), [
      ...(canStay
        ? [{ text: t("cups.draft.unsaved.stay"), style: "cancel" as const }]
        : [{ text: t("cups.draft.unsaved.later"), style: "cancel" as const }]),
      {
        text: t("cups.draft.unsaved.discard"),
        style: "destructive",
        onPress: () => {
          discardDraft();
          then?.();
        },
      },
      {
        text: t("cups.draft.unsaved.apply"),
        onPress: () => {
          if (apply()) then?.();
        },
      },
    ]);
  };
  // The listeners below outlive the render that registered them.
  const promptRef = useRef(promptUnsaved);
  promptRef.current = promptUnsaved;

  useEffect(() => {
    if (!hasUnsavedChanges) return undefined;
    return navigation.addListener("beforeRemove", (event) => {
      event.preventDefault();
      promptRef.current(() => navigation.dispatch(event.data.action));
    });
  }, [hasUnsavedChanges, navigation]);

  // A tab never fires `beforeRemove` — switching tabs only blurs this screen.
  // The navigation has already happened by then, so the prompt cannot hold
  // the person here; it still makes them choose instead of leaving a draft
  // that silently sits there. The draft survives 「等等再說」 either way.
  const unsavedRef = useRef(hasUnsavedChanges);
  unsavedRef.current = hasUnsavedChanges;
  // Set when the editor itself opens a screen on top (the menu): the draft is
  // meant to be waiting when the person comes back, so there is nothing to ask.
  const openingOnTop = useRef(false);
  useFocusEffect(
    useCallback(
      () => () => {
        if (openingOnTop.current) {
          openingOnTop.current = false;
          return;
        }
        if (unsavedRef.current) promptRef.current(undefined, { canStay: false });
      },
      [],
    ),
  );

  const setSweetnessValue = (value: (typeof SWEETNESS_LEVELS)[number]) => {
    updateDraftCup(setSweetness(previewCup, value).cup);
  };

  const setIceValue = (value: IceLevel) => {
    updateDraftCup(setIce(previewCup, value).cup);
  };

  const editTopping = (topping: Topping, strength: ToppingStrength) => {
    const result = setToppingStrength(previewCup, topping.id, strength);
    if (result.kind === "updated") updateDraftCup(result.cup);
  };

  const removeSelectedTopping = () => {
    if (!editingToppingId) return;
    const result = removeTopping(previewCup, editingToppingId);
    if (result.kind === "removed") updateDraftCup(result.cup);
    setEditingToppingId(null);
  };

  const addNewTopping = (topping: Topping) => {
    const result = addTopping(previewCup, topping);
    if (result.kind === "added") {
      updateDraftCup(result.cup);
      setAddVisible(false);
      return;
    }
    if (result.kind === "duplicate") {
      setAddVisible(false);
      setEditingToppingId(result.existingId);
      return;
    }
    setAddVisible(false);
    setReplaceRequest({ topping });
  };

  const replaceExistingTopping = (removeId: string) => {
    if (!replaceRequest) return;
    const result = replaceTopping(previewCup, removeId, replaceRequest.topping);
    if (result.kind === "replaced") updateDraftCup(result.cup);
    setReplaceRequest(null);
  };

  const selectCup = (cupId: string) => {
    if (cupId === cup.id || !hasUnsavedChanges) {
      onSelectCup(cupId);
      return;
    }
    promptUnsaved(() => onSelectCup(cupId));
  };

  return (
    <View style={styles.root}>
      <Animated.View entering={sectionEntering(reducedMotion, 0)}>
        <CupSwitcher
          activeCupId={cup.id}
          cups={cupsState.cups}
          onAdd={onAdd}
          onSelect={selectCup}
        />
      </Animated.View>

      <Animated.View
        entering={sectionEntering(reducedMotion, 40)}
        style={styles.titleRow}
      >
        <View style={styles.titleText}>
          <ThemedText variant="headlineMedium">{cup.name}</ThemedText>
          <ThemedText variant="bodySmall" tone="secondary">
            {t("cups.editor.title")} · v{cup.revision}
          </ThemedText>
        </View>
        <Pressable
          accessibilityLabel={t("cups.rename")}
          accessibilityRole="button"
          onPress={() => setRenameVisible(true)}
          style={styles.iconAction}
        >
          <Ionicons name="pencil-outline" size={20} color={theme.accent} />
        </Pressable>
      </Animated.View>

      <Animated.View entering={sectionEntering(reducedMotion, 80)}>
        <CupVisual
          appliedLabel={t("cups.visual.applied")}
          emptyLabel={t("cups.visual.empty")}
          feedbackToken={feedbackToken}
          ice={draft.ice}
          summary={recipeSummary}
          sweetness={draft.sweetness}
          toppings={draft.toppings}
        />
      </Animated.View>

      {recoveryAvailable ? (
        <Animated.View entering={sectionEntering(reducedMotion, 100)}>
          <ThemedSurface variant="outlined" padded style={styles.recovery}>
            <ThemedText variant="titleSmall">
              {t("cups.draft.recover.title")}
            </ThemedText>
            <ThemedText variant="bodySmall" tone="secondary">
              {t("cups.draft.recover.body")}
            </ThemedText>
            <View style={styles.inlineActions}>
              <ThemedButton
                label={t("cups.draft.recover.action")}
                onPress={() => setRecoveryAvailable(false)}
                size="sm"
              />
              <ThemedButton
                label={t("cups.draft.discard")}
                onPress={discardDraft}
                size="sm"
                variant="ghost"
              />
            </View>
          </ThemedSurface>
        </Animated.View>
      ) : null}

      <Animated.View
        entering={sectionEntering(reducedMotion, 120)}
        style={styles.recipe}
      >
        <ChoiceSection
          descriptions={SWEETNESS_LEVELS.map((level) =>
            t(`cups.sweetness.description.${level}` as TranslationKey),
          )}
          help={t("cups.sweetness.help")}
          glyph={(level, active) => (
            <SugarGlyph
              level={level}
              color={active ? theme.accent : palette.cupStroke}
              muted={theme.text.tertiary}
            />
          )}
          labels={SWEETNESS_LEVELS.map((level) =>
            t(`cups.sweetness.${level}` as TranslationKey),
          )}
          title={t("cups.sweetness")}
          values={SWEETNESS_LEVELS}
          selected={draft.sweetness}
          onSelect={setSweetnessValue}
        />
        <ChoiceSection
          descriptions={ICE_LEVELS.map((level) =>
            t(`cups.ice.description.${level}` as TranslationKey),
          )}
          help={t("cups.ice.help")}
          glyph={(level, active) => (
            <IceGlyph
              level={level}
              color={active ? theme.accent : palette.cupStroke}
              muted={theme.text.tertiary}
            />
          )}
          labels={ICE_LEVELS.map((level) =>
            t(`cups.ice.${level}` as TranslationKey),
          )}
          title={t("cups.ice")}
          values={ICE_LEVELS}
          selected={draft.ice}
          onSelect={setIceValue}
        />

        <View style={styles.section}>
          <View style={styles.sectionHeading}>
            <ThemedText variant="titleLarge">{t("cups.toppings")}</ThemedText>
            <ThemedText variant="caption" tone="tertiary">
              {draft.toppings.length}/{MAX_TOPPINGS_PER_CUP}
            </ThemedText>
          </View>
          {draft.toppings.length > 0 ? (
            <View style={styles.toppings}>
              {draft.toppings.map((topping, index) => (
                <Animated.View
                  key={topping.id}
                  entering={sectionEntering(reducedMotion, index * 35)}
                >
                  <ToppingBall
                    kind={topping.kind}
                    palette={palette}
                    infoOn={
                      info.state.kind === "ready" &&
                      info.state.keys.has(infoSubscriptionKey(cup.id, topping.id))
                    }
                    label={topping.label}
                    onPress={() => setEditingToppingId(topping.id)}
                    strengthLabel={t(
                      `cups.topping.strength.${topping.strength}` as TranslationKey,
                    )}
                  />
                </Animated.View>
              ))}
            </View>
          ) : (
            <ThemedText variant="bodySmall" tone="secondary">
              {t("cups.toppings.empty")}
            </ThemedText>
          )}
          <ThemedButton
            label={t("cups.toppings.add")}
            onPress={() => setAddVisible(true)}
            variant="outline"
            fullWidth
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("menu.entry.title")}
            accessibilityHint={t("menu.entry.body")}
            onPress={() => {
              openingOnTop.current = true;
              router.push("/source/menu");
            }}
          >
            <ThemedSurface variant="outlined" style={styles.menuEntry}>
              <MiniCup palette={palette} size={36} pearls={4} />
              <View style={styles.menuEntryText}>
                <ThemedText variant="titleSmall">
                  {t("menu.entry.title")}
                </ThemedText>
                <ThemedText variant="captionSmall" tone="secondary">
                  {t("menu.entry.body")}
                </ThemedText>
              </View>
              <Ionicons
                name="chevron-forward"
                size={18}
                color={theme.text.tertiary}
              />
            </ThemedSurface>
          </Pressable>
        </View>

        <ThemedSurface variant="sunken" padded style={styles.summary}>
          <ThemedText variant="titleSmall">
            {t("cups.editor.summary")}
          </ThemedText>
          <ThemedText selectable variant="bodySmall" tone="secondary">
            {recipeSummary}
          </ThemedText>
        </ThemedSurface>

        {saveError ? (
          <ThemedText variant="bodySmall" tone="error">
            {t("error.unknown")}
          </ThemedText>
        ) : null}

        <ThemedButton
          disabled={!hasUnsavedChanges}
          haptic="success"
          label={t("cups.editor.apply")}
          onPress={apply}
          fullWidth
        />
      </Animated.View>

      <Animated.View entering={sectionEntering(reducedMotion, 160)}>
        <Preview preview={preview} />
      </Animated.View>

      <Animated.View
        entering={sectionEntering(reducedMotion, 200)}
        style={styles.management}
      >
        <ThemedText variant="titleSmall" tone="tertiary">
          {t("cups.manage")}
        </ThemedText>
        <View style={styles.inlineActions}>
          <ThemedButton
            disabled={cup.order === 0}
            label={t("cups.moveUp")}
            onPress={() => onMove("up")}
            size="sm"
            variant="secondary"
          />
          <ThemedButton
            disabled={cup.order === cupsState.cups.length - 1}
            label={t("cups.moveDown")}
            onPress={() => onMove("down")}
            size="sm"
            variant="secondary"
          />
          {cupsState.cups.length > 1 ? (
            <ThemedButton
              label={t("cups.delete")}
              onPress={onDelete}
              size="sm"
              variant="destructive-ghost"
            />
          ) : null}
        </View>
      </Animated.View>

      <CupNameSheet
        initialValue={cup.name}
        onCancel={() => setRenameVisible(false)}
        onSubmit={(name) => {
          if (onRename(name)) setRenameVisible(false);
        }}
        visible={renameVisible}
      />

      <ToppingAddSheet
        onAdd={addNewTopping}
        onCancel={() => setAddVisible(false)}
        palette={palette}
        suggestions={toppingSuggestions}
        t={t}
        theme={theme}
        visible={addVisible}
      />

      <ToppingEditSheet
        info={toppingInfoState(info.state, cup, editingTopping)}
        osAlert={
          editingTopping &&
          info.state.kind === "ready" &&
          info.state.keys.has(infoSubscriptionKey(cup.id, editingTopping.id)) ? (
            <OsAlertSwitch
              on={info.state.osAlertKeys.has(infoSubscriptionKey(cup.id, editingTopping.id))}
              onChange={(enabled) =>
                info.setOsAlert(cup.id, editingTopping.id, enabled)
              }
            />
          ) : null
        }
        onToggleInfo={(enabled) => {
          if (!editingTopping) return;
          void info
            .toggle(cupsState, cup.id, editingTopping.id, enabled)
            .catch(() => undefined);
        }}
        onCancel={() => setEditingToppingId(null)}
        onRemove={removeSelectedTopping}
        onStrengthChange={(strength) => {
          if (editingTopping) editTopping(editingTopping, strength);
        }}
        t={t}
        theme={theme}
        topping={editingTopping}
      />

      <Modal
        transparent
        visible={replaceRequest !== null}
        animationType="slide"
        onRequestClose={() => setReplaceRequest(null)}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            style={styles.backdrop}
            onPress={() => setReplaceRequest(null)}
          />
          <View
            style={[
              styles.sheet,
              { backgroundColor: theme.background.secondary },
            ]}
          >
            <ThemedText variant="headlineMedium">
              {t("cups.topping.replace.title")}
            </ThemedText>
            <ThemedText variant="bodySmall" tone="secondary">
              {t("cups.topping.replace.body")}
            </ThemedText>
            <View style={styles.replaceList}>
              {draft.toppings.map((topping) => (
                <ThemedButton
                  key={topping.id}
                  label={`${topping.label} · ${t("cups.topping.replace.action")}`}
                  onPress={() => replaceExistingTopping(topping.id)}
                  variant="secondary"
                  fullWidth
                />
              ))}
            </View>
            <ThemedButton
              label={t("common.cancel")}
              onPress={() => setReplaceRequest(null)}
              variant="ghost"
              fullWidth
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

function ChoiceSection<T extends string | number>({
  descriptions,
  glyph,
  help,
  labels,
  onSelect,
  selected,
  title,
  values,
}: {
  descriptions: readonly string[];
  glyph?: (value: T, active: boolean) => ReactNode;
  help: string;
  labels: readonly string[];
  onSelect: (value: T) => void;
  selected: T;
  title: string;
  values: readonly T[];
}) {
  const { theme } = useTheme();
  return (
    <View style={styles.section}>
      <ThemedText variant="titleLarge">{title}</ThemedText>
      <ThemedText variant="bodySmall" tone="tertiary">
        {help}
      </ThemedText>
      <View style={styles.choices}>
        {values.map((value, index) => (
          <ChoiceOption
            key={String(value)}
            active={value === selected}
            description={descriptions[index] ?? ""}
            glyph={glyph?.(value, value === selected)}
            label={labels[index] ?? String(value)}
            onPress={() => onSelect(value)}
            theme={theme}
          />
        ))}
      </View>
      <ThemedText selectable variant="bodySmall" tone="secondary">
        {descriptions[values.indexOf(selected)] ?? ""}
      </ThemedText>
    </View>
  );
}

function ChoiceOption({
  active,
  description,
  glyph,
  label,
  onPress,
  theme,
}: {
  active: boolean;
  description: string;
  glyph?: ReactNode;
  label: string;
  onPress: () => void;
  theme: ReturnType<typeof useTheme>["theme"];
}) {
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Animated.View style={[styles.choiceWrap, animatedStyle]}>
      <Pressable
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        accessibilityValue={{ text: description }}
        onPress={onPress}
        onPressIn={() => {
          scale.value = withSpring(0.97, Motion.spring);
        }}
        onPressOut={() => {
          scale.value = withSpring(1, Motion.spring);
        }}
        style={[
          styles.choice,
          {
            backgroundColor: active
              ? theme.accentSoft
              : theme.background.secondary,
            borderColor: active ? theme.accent : theme.glassBorder,
          },
        ]}
      >
        {glyph}
        <ThemedText variant="caption" tone={active ? "primary" : "secondary"}>
          {label}
        </ThemedText>
      </Pressable>
    </Animated.View>
  );
}

function ToppingBall({
  infoOn,
  kind,
  label,
  onPress,
  palette,
  strengthLabel,
}: {
  infoOn: boolean;
  kind: ToppingKind;
  label: string;
  palette: TeaPalette;
  onPress: () => void;
  strengthLabel: string;
}) {
  const { theme } = useTheme();
  const t = useT();
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Animated.View style={animatedStyle}>
      <Pressable
        accessibilityLabel={[label, strengthLabel, infoOn ? t("cups.topping.info.on") : null]
          .filter(Boolean)
          .join(", ")}
        accessibilityRole="button"
        onPress={onPress}
        onPressIn={() => {
          scale.value = withSpring(0.96, Motion.spring);
        }}
        onPressOut={() => {
          scale.value = withSpring(1, Motion.spring);
        }}
        style={[styles.toppingBall, { backgroundColor: theme.accentSoft }]}
      >
        <ToppingIcon kind={kind} size={20} palette={palette} />
        <ThemedText
          variant="caption"
          style={styles.ballText}
          numberOfLines={2}
        >
          {label}
        </ThemedText>
        <ThemedText variant="captionSmall" tone="tertiary">
          {strengthLabel}
        </ThemedText>
        {infoOn ? (
          <Ionicons
            name="notifications"
            size={12}
            color={theme.text.secondary}
            style={styles.ballBell}
          />
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

type ToppingInfoState =
  | { kind: "loading" | "error" | "needs_apply" }
  | { kind: "ready"; on: boolean };

/**
 * §7.5: only a topping in the cup's *applied* recipe can have a bell. One that
 * exists only in the draft says so rather than offering a switch that would
 * point at nothing if the draft is never applied.
 */
function toppingInfoState(
  state: ReturnType<typeof useInfoSubscriptions>["state"],
  cup: Cup,
  topping: Topping | undefined,
): ToppingInfoState {
  if (!topping || !cup.toppings.some((item) => item.id === topping.id)) {
    return { kind: "needs_apply" };
  }
  if (state.kind !== "ready") return { kind: state.kind };
  return { kind: "ready", on: state.keys.has(infoSubscriptionKey(cup.id, topping.id)) };
}

function Preview({ preview }: { preview: CupPreviewState }) {
  const t = useT();
  return (
    <View style={styles.preview}>
      <ThemedText variant="titleLarge">{t("cups.preview")}</ThemedText>
      {preview.kind === "loading" ? (
        <ThemedText variant="bodySmall" tone="secondary">
          {t("cups.preview.loading")}
        </ThemedText>
      ) : preview.kind === "error" ? (
        <ThemedText variant="bodySmall" tone="error">
          {t("cups.preview.error")}
        </ThemedText>
      ) : preview.posts.length === 0 ? (
        <ThemedText variant="bodySmall" tone="secondary">
          {t("cups.preview.empty")}
        </ThemedText>
      ) : (
        <View style={styles.previewList}>
          {preview.fallbackReason ? (
            <FeedModelFallback reason={preview.fallbackReason} />
          ) : null}
          {preview.posts.slice(0, 5).map((post) => (
            <ThemedSurface
              key={post.id}
              variant="card"
              padded
              style={styles.previewCard}
            >
              <ThemedText variant="bodyMedium">{post.text}</ThemedText>
              <ThemedText variant="captionSmall" tone="tertiary">
                {post.author.handle}
              </ThemedText>
            </ThemedSurface>
          ))}
        </View>
      )}
    </View>
  );
}

function ToppingAddSheet({
  onAdd,
  onCancel,
  palette,
  suggestions,
  t,
  theme,
  visible,
}: {
  onAdd: (topping: Topping) => void;
  onCancel: () => void;
  palette: TeaPalette;
  suggestions: readonly ToppingSuggestion[];
  t: ReturnType<typeof useT>;
  theme: ReturnType<typeof useTheme>["theme"];
  visible: boolean;
}) {
  const [customVisible, setCustomVisible] = useState(false);
  const [kind, setKind] = useState<ToppingKind>("semantic");
  const [target, setTarget] = useState("");
  const [label, setLabel] = useState("");
  const [format, setFormat] = useState<ToppingFormatTarget>("short_text");
  const [error, setError] = useState(false);

  useEffect(() => {
    if (visible) {
      setKind("semantic");
      setTarget("");
      setLabel("");
      setFormat("short_text");
      setError(false);
      setCustomVisible(false);
    }
  }, [visible]);

  const addSuggestion = (suggestion: ToppingSuggestion) => {
    onAdd({
      createdBy: "accepted_suggestion",
      id: localId("topping"),
      kind: suggestion.kind,
      label: suggestion.label,
      strength: "normal",
      target: suggestion.target,
    });
  };

  const submit = () => {
    const actualTarget = kind === "format" ? format : target.trim();
    if (!actualTarget) {
      setError(true);
      return;
    }
    const displayLabel =
      label.trim() ||
      (kind === "format"
        ? t(`cups.topping.format.${format}` as TranslationKey)
        : actualTarget);
    onAdd({
      createdBy: "user",
      id: localId("topping"),
      kind,
      label: Array.from(displayLabel).slice(0, 24).join(""),
      strength: "normal",
      target: actualTarget,
    });
  };

  return (
    <Modal
      transparent
      visible={visible}
      animationType="slide"
      onRequestClose={onCancel}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.modalOverlay}
      >
        <Pressable style={styles.backdrop} onPress={onCancel} />
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.background.secondary },
          ]}
        >
          <ThemedText variant="headlineMedium">
            {t("cups.topping.add.title")}
          </ThemedText>
          <View style={styles.suggestionHeader}>
            <ThemedText variant="titleSmall">
              {t("cups.topping.suggestions.title")}
            </ThemedText>
            <ThemedText variant="captionSmall" tone="tertiary">
              {suggestions.some((suggestion) => suggestion.source === "local")
                ? t("cups.topping.suggestions.local")
                : t("cups.topping.suggestions.fallback")}
            </ThemedText>
          </View>
          <View style={styles.suggestions}>
            {suggestions.map((suggestion) => (
              <ThemedButton
                key={`${suggestion.kind}:${suggestion.target}`}
                accessibilityLabel={`${suggestion.label}, ${t(`cups.topping.suggestions.kind.${suggestion.kind}` as TranslationKey)}`}
                haptic="selection"
                label={suggestion.label}
                onPress={() => addSuggestion(suggestion)}
                size="md"
                variant="secondary"
              />
            ))}
          </View>
          <ThemedButton
            label={t("cups.topping.custom")}
            onPress={() => setCustomVisible((value) => !value)}
            variant="ghost"
            fullWidth
          />
          {customVisible ? (
            <View style={styles.customForm}>
              <ThemedText variant="titleSmall" tone="secondary">
                {t("cups.topping.custom.title")}
              </ThemedText>
              <ThemedText variant="captionSmall" tone="tertiary">
                {t("cups.topping.kind")}
              </ThemedText>
              <View style={styles.kindRow}>
                {(["semantic", "person", "format"] as const).map((value) => (
                  <KindButton
                    key={value}
                    icon={<ToppingIcon kind={value} size={18} palette={palette} />}
                    active={kind === value}
                    label={t(`cups.topping.kind.${value}` as TranslationKey)}
                    onPress={() => {
                      setKind(value);
                      setError(false);
                    }}
                  />
                ))}
              </View>
              {kind === "format" ? (
                <View style={styles.formatList}>
                  {(["short_text", "long_text", "has_emoji"] as const).map(
                    (value) => (
                      <KindButton
                        key={value}
                        active={format === value}
                        label={t(
                          `cups.topping.format.${value}` as TranslationKey,
                        )}
                        onPress={() => setFormat(value)}
                      />
                    ),
                  )}
                </View>
              ) : (
                <ThemedInput
                  error={error ? t("cups.rename.invalid") : undefined}
                  label={t("cups.topping.target")}
                  maxLength={64}
                  onChangeText={(value) => {
                    setTarget(value);
                    setError(false);
                  }}
                  placeholder={t("cups.topping.target.placeholder")}
                  value={target}
                />
              )}
              <ThemedInput
                label={t("cups.topping.label")}
                maxLength={24}
                onChangeText={setLabel}
                placeholder={t("cups.topping.label.placeholder")}
                value={label}
              />
              <ThemedButton
                label={t("cups.topping.custom.action")}
                onPress={submit}
                fullWidth
              />
            </View>
          ) : null}
          <ThemedButton
            label={t("common.cancel")}
            onPress={onCancel}
            variant="ghost"
            fullWidth
          />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function KindButton({
  active,
  icon,
  label,
  onPress,
}: {
  active: boolean;
  icon?: ReactNode;
  label: string;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[
        styles.kindButton,
        {
          backgroundColor: active
            ? theme.accentSoft
            : theme.background.tertiary,
          borderColor: active ? theme.accent : theme.glassBorder,
        },
      ]}
    >
      {icon}
      <ThemedText variant="caption" tone={active ? "primary" : "secondary"}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

function ToppingEditSheet({
  info,
  osAlert,
  onCancel,
  onRemove,
  onStrengthChange,
  onToggleInfo,
  t,
  theme,
  topping,
}: {
  info: ToppingInfoState;
  /** 「也跳系統通知」, when this topping's bell is on (§15.3). */
  osAlert: ReactNode;
  onToggleInfo: (enabled: boolean) => void;
  onCancel: () => void;
  onRemove: () => void;
  onStrengthChange: (strength: ToppingStrength) => void;
  t: ReturnType<typeof useT>;
  theme: ReturnType<typeof useTheme>["theme"];
  topping: Topping | undefined;
}) {
  return (
    <Modal
      transparent
      visible={topping !== undefined}
      animationType="slide"
      onRequestClose={onCancel}
    >
      <View style={styles.modalOverlay}>
        <Pressable style={styles.backdrop} onPress={onCancel} />
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.background.secondary },
          ]}
        >
          <ThemedText variant="headlineMedium">{topping?.label}</ThemedText>
          <ThemedText variant="titleSmall" tone="secondary">
            {t("cups.topping.strength")}
          </ThemedText>
          <View style={styles.kindRow}>
            {(["light", "normal", "extra"] as const).map((strength) => (
              <KindButton
                key={strength}
                active={topping?.strength === strength}
                label={t(`cups.topping.strength.${strength}` as TranslationKey)}
                onPress={() => onStrengthChange(strength)}
              />
            ))}
          </View>
          {/* Not part of the recipe: toggling never touches the draft or the
              revision (§7.5), so it takes effect immediately. */}
          <SettingsSwitchRow
            icon="notifications-outline"
            label={t("cups.topping.info")}
            description={
              info.kind === "needs_apply"
                ? t("cups.topping.info.needsApply")
                : info.kind === "error"
                  ? t("cups.topping.info.error")
                  : t("cups.topping.info.help")
            }
            disabled={info.kind !== "ready"}
            value={info.kind === "ready" && info.on}
            onValueChange={onToggleInfo}
          />
          {osAlert}
          <ThemedButton
            label={t("cups.topping.remove")}
            onPress={onRemove}
            variant="destructive-ghost"
            fullWidth
          />
          <ThemedButton
            label={t("common.close")}
            onPress={onCancel}
            variant="ghost"
            fullWidth
          />
        </View>
      </View>
    </Modal>
  );
}

function sectionEntering(reducedMotion: boolean, delay: number) {
  if (reducedMotion) return FadeIn.duration(140).delay(delay);
  return FadeInDown.duration(220).delay(delay).easing(Easing.out(Easing.cubic));
}

const styles = StyleSheet.create({
  root: {
    gap: Spacing.lg,
  },
  titleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: Spacing.md,
    paddingHorizontal: Spacing.screenPadding,
  },
  titleText: {
    flex: 1,
    gap: Spacing.xxs,
  },
  iconAction: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: Size.recommendedTouchTarget,
    minHeight: Size.recommendedTouchTarget,
  },
  recovery: {
    gap: Spacing.xs,
    marginHorizontal: Spacing.screenPadding,
  },
  inlineActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.xs,
  },
  recipe: {
    gap: Spacing.lg,
    paddingHorizontal: Spacing.screenPadding,
  },
  section: {
    gap: Spacing.sm,
  },
  sectionHeading: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  choices: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.xs,
  },
  choiceWrap: {
    flexGrow: 1,
  },
  choice: {
    alignItems: "center",
    gap: Spacing.xxs,
    justifyContent: "center",
    minHeight: Size.recommendedTouchTarget,
    paddingVertical: Spacing.xs,
    flexGrow: 1,
    paddingHorizontal: Spacing.xs,
    borderRadius: Radius.chip,
    borderWidth: 1,
  },
  toppings: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.sm,
  },
  toppingBall: {
    alignItems: "center",
    gap: 2,
    justifyContent: "center",
    width: 84,
    height: 84,
    padding: Spacing.xs,
    borderRadius: Radius.full,
    ...Shadow.subtle,
  },
  ballText: {
    textAlign: "center",
  },
  ballBell: {
    position: "absolute",
    top: Spacing.xs,
    right: Spacing.xs,
  },
  summary: {
    gap: Spacing.xs,
  },
  menuEntry: {
    alignItems: "center",
    borderRadius: Radius.lg,
    flexDirection: "row",
    gap: Spacing.sm,
    minHeight: Size.recommendedTouchTarget,
    padding: Spacing.sm,
  },
  menuEntryText: {
    flex: 1,
    gap: 2,
  },
  suggestionHeader: {
    gap: Spacing.xxs,
  },
  suggestions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.xs,
  },
  customForm: {
    gap: Spacing.md,
  },
  management: {
    gap: Spacing.sm,
    paddingHorizontal: Spacing.screenPadding,
    paddingBottom: Spacing.xl,
  },
  preview: {
    gap: Spacing.sm,
    paddingHorizontal: Spacing.screenPadding,
  },
  previewList: {
    gap: Spacing.sm,
  },
  previewCard: {
    gap: Spacing.xs,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  sheet: {
    gap: Spacing.md,
    padding: Spacing.xl,
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
  },
  kindRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.xs,
  },
  kindButton: {
    alignItems: "center",
    flexDirection: "row",
    gap: Spacing.xxs,
    justifyContent: "center",
    minHeight: Size.recommendedTouchTarget,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.chip,
    borderWidth: 1,
  },
  formatList: {
    gap: Spacing.xs,
  },
  replaceList: {
    gap: Spacing.xs,
  },
});
