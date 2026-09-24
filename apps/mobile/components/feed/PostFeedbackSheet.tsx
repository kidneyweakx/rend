import type { Post, Topping, ToppingStrength } from "@repo/core";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { Radius, Size, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import {
  markDismissed,
  openAlgorithmDatabase,
  readDeclinedSuggestionHashes,
  recordDeclinedSuggestions,
} from "../../libs/algorithm";
import { addAvoidRule, useAvoidRules, useCups } from "../../libs/cups";
import { toppingsThatLifted } from "../../libs/feed/explain";
import { readExplanation } from "../../libs/feed/explanation-store";
import {
  acceptMoreOption,
  avoidOptionsForPost,
  formatTargetsOf,
  moreOptionsForPost,
  nextWeakerStrength,
  stepDownTopping,
  toppingFromOption,
  type AvoidOption,
  type MoreOption,
} from "../../libs/feedback/post-feedback";
import { useT, type TranslationKey } from "../../libs/i18n";
import { hapticsBridge } from "../../modules/haptics/hapticsBridge";
import { ThemedButton, ThemedText } from "../themed";
import { PostExplanationView } from "./PostExplanationView";

export interface PostFeedbackActions {
  /** Take posts off screen without touching the reservoir (see `useFeed`). */
  hidePosts: (ids: readonly string[], scope?: "cup" | "profile") => void;
  /** The recipe or avoids changed — rerank locally. Never a forced sync. */
  onRecipeChanged: () => void;
}

/**
 * The per-post feedback entry (§14.1), as a hook the feed screen hooks in with
 * two lines: `open` for the card's button, `sheet` somewhere in the tree.
 *
 * Kept out of `PostMenu` on purpose. That menu is report / block / delete —
 * server writes, gated behind an account. Everything here is local, so a guest
 * gets all of it, and so does a post the device fetched directly with no
 * server-side id to report.
 */
export function usePostFeedback(actions: PostFeedbackActions): {
  open: (post: Post) => void;
  sheet: ReactNode;
} {
  const [post, setPost] = useState<Post | null>(null);
  const open = useCallback((next: Post) => setPost(next), []);
  const close = useCallback(() => setPost(null), []);
  const sheet = post ? (
    <PostFeedbackSheet actions={actions} onClose={close} post={post} />
  ) : null;
  return { open, sheet };
}

type Mode =
  | { kind: "menu" }
  | { kind: "why" }
  | { kind: "more" }
  | { kind: "replace"; topping: Topping }
  | { kind: "less" }
  | { kind: "avoid" };

function PostFeedbackSheet({
  actions,
  onClose,
  post,
}: {
  actions: PostFeedbackActions;
  onClose: () => void;
  post: Post;
}) {
  const t = useT();
  const { theme } = useTheme();
  const reducedMotion = useReducedMotion();
  const { activeCup, profileKey, save, state } = useCups();
  const { avoids, save: saveAvoids } = useAvoidRules();
  const [mode, setMode] = useState<Mode>({ kind: "menu" });
  const [declined, setDeclined] = useState<ReadonlySet<string> | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Read once when the sheet opens: the diagnostic of the pass that put this
  // card on screen, if that pass is still the one in memory.
  const explanation = useMemo(
    () => (activeCup ? readExplanation(profileKey, activeCup.id, post.id) : null),
    [activeCup, post.id, profileKey],
  );

  useEffect(() => {
    if (mode.kind !== "more" || declined !== null) return;
    let cancelled = false;
    void openAlgorithmDatabase()
      .then((db) => readDeclinedSuggestionHashes(db, profileKey, Date.now()))
      .then((hashes) => {
        if (!cancelled) setDeclined(hashes);
      })
      .catch(() => {
        // No cooldown data is not a reason to withhold the options; it only
        // means nothing is pushed down this time.
        if (!cancelled) setDeclined(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [declined, mode.kind, profileKey]);

  if (!activeCup) return null;

  const moreOptions =
    declined === null ? null : moreOptionsForPost(post, activeCup, avoids, declined);
  const avoidOptions = avoidOptionsForPost(post, explanation?.deliveryReasons ?? [], avoids);
  const lifted = liftedToppings(activeCup.toppings, explanation, post);

  const fail = () => Alert.alert(t("feedback.failed"));

  const dismiss = () => {
    actions.hidePosts([post.id], "cup");
    onClose();
    void openAlgorithmDatabase()
      .then((db) => markDismissed(db, profileKey, activeCup.id, [post.id]))
      .catch(() => undefined);
  };

  const optionLabel = (option: MoreOption) =>
    option.label ?? t(`cups.topping.format.${option.target}` as TranslationKey);

  const accept = (topping: Topping, replaceId?: string) => {
    const result = acceptMoreOption(state, activeCup.id, topping, Date.now(), replaceId);
    if (result.kind === "replace_required") {
      setMode({ kind: "replace", topping });
      return;
    }
    if (result.kind !== "applied") {
      fail();
      return;
    }
    try {
      save(result.state);
    } catch {
      fail();
      return;
    }
    hapticsBridge.success();
    setNotice(t("feedback.more.added", { cup: activeCup.name }));
    setMode({ kind: "menu" });
    actions.onRecipeChanged();
  };

  const declineAll = (options: readonly MoreOption[]) => {
    void openAlgorithmDatabase()
      .then((db) =>
        recordDeclinedSuggestions(
          db,
          profileKey,
          options.map(({ kind, target }) => ({ kind, target })),
          Date.now(),
        ),
      )
      .catch(() => undefined);
    onClose();
  };

  const stepDown = (toppingId: string) => {
    const result = stepDownTopping(state, activeCup.id, toppingId, Date.now());
    if (result.kind !== "applied") {
      fail();
      return;
    }
    try {
      save(result.state);
    } catch {
      fail();
      return;
    }
    setNotice(t("feedback.less.done", { cup: activeCup.name }));
    setMode({ kind: "menu" });
    actions.onRecipeChanged();
  };

  const confirmAvoid = (option: AvoidOption) => {
    // §7.3: the scope is stated before the rule exists, not after.
    hapticsBridge.warning();
    Alert.alert(
      t("feedback.avoid.confirm.title", { label: option.label }),
      t("feedback.avoid.confirm.body"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("feedback.avoid"),
          style: "destructive",
          onPress: () => {
            const result = addAvoidRule(avoids, {
              id: localId("avoid"),
              kind: option.kind,
              now: Date.now(),
              target: option.target,
            });
            if (result.kind === "invalid") {
              fail();
              return;
            }
            if (result.kind === "added") {
              try {
                saveAvoids(result.avoids);
              } catch {
                fail();
                return;
              }
            }
            actions.hidePosts([post.id], "profile");
            actions.onRecipeChanged();
            setNotice(t("feedback.avoid.done", { label: option.label }));
            setMode({ kind: "menu" });
          },
        },
      ],
    );
  };

  return (
    <Modal
      transparent
      visible
      animationType={reducedMotion ? "fade" : "slide"}
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          accessibilityLabel={t("common.close")}
          accessibilityRole="button"
          onPress={onClose}
          style={styles.backdrop}
        />
        <View style={[styles.sheet, { backgroundColor: theme.background.secondary }]}>
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <ThemedText variant="headlineMedium">
              {t("feedback.title", { cup: activeCup.name })}
            </ThemedText>
            <ThemedText numberOfLines={2} variant="bodySmall" tone="secondary">
              {post.text}
            </ThemedText>
            {notice ? (
              <ThemedText accessibilityLiveRegion="polite" variant="bodySmall" tone="accent">
                {notice}
              </ThemedText>
            ) : null}

            {mode.kind === "menu" ? (
              <View style={styles.list}>
                <ThemedButton label={t("feedback.why")} onPress={() => setMode({ kind: "why" })} variant="secondary" fullWidth />
                <ThemedButton label={t("feedback.more")} onPress={() => setMode({ kind: "more" })} variant="secondary" fullWidth />
                <ThemedButton label={t("feedback.less")} onPress={() => setMode({ kind: "less" })} variant="secondary" fullWidth />
                <ThemedButton label={t("feedback.avoid")} onPress={() => setMode({ kind: "avoid" })} variant="secondary" fullWidth />
                <ThemedButton label={t("feedback.dismiss")} onPress={dismiss} variant="secondary" fullWidth />
                <ThemedText variant="caption" tone="tertiary">
                  {t("feedback.dismiss.help")}
                </ThemedText>
              </View>
            ) : null}

            {mode.kind === "why" ? (
              <PostExplanationView
                currentRevision={activeCup.revision}
                explanation={explanation}
                post={post}
              />
            ) : null}

            {mode.kind === "more" ? (
              <View style={styles.list}>
                <ThemedText variant="titleMedium">{t("feedback.more.title")}</ThemedText>
                <ThemedText variant="bodySmall" tone="secondary">
                  {t("feedback.more.body", { cup: activeCup.name })}
                </ThemedText>
                {moreOptions === null ? (
                  <ThemedText variant="bodySmall" tone="secondary">
                    {t("common.loading")}
                  </ThemedText>
                ) : moreOptions.length === 0 ? (
                  <ThemedText variant="bodySmall" tone="secondary">
                    {t("feedback.more.none")}
                  </ThemedText>
                ) : (
                  <>
                    {moreOptions.map((option) => (
                      <View key={`${option.kind}:${option.target}`} style={styles.option}>
                        <ThemedButton
                          accessibilityLabel={`${optionLabel(option)}, ${t(`feedback.more.source.${option.source}` as TranslationKey)}`}
                          label={optionLabel(option)}
                          onPress={() =>
                            accept(toppingFromOption(option, optionLabel(option), localId("topping")))
                          }
                          variant="outline"
                          fullWidth
                        />
                        <ThemedText variant="caption" tone="tertiary">
                          {t(`feedback.more.source.${option.source}` as TranslationKey)}
                          {option.declined ? ` · ${t("feedback.more.declined")}` : ""}
                        </ThemedText>
                      </View>
                    ))}
                    <ThemedButton
                      label={t("feedback.more.declineAll")}
                      onPress={() => declineAll(moreOptions)}
                      variant="ghost"
                      fullWidth
                    />
                  </>
                )}
              </View>
            ) : null}

            {mode.kind === "replace" ? (
              <View style={styles.list}>
                <ThemedText variant="titleMedium">{t("cups.topping.replace.title")}</ThemedText>
                <ThemedText variant="bodySmall" tone="secondary">
                  {t("cups.topping.replace.body")}
                </ThemedText>
                {activeCup.toppings.map((topping) => (
                  <ThemedButton
                    key={topping.id}
                    haptic="success"
                    label={`${topping.label} · ${t("cups.topping.replace.action")}`}
                    onPress={() => accept(mode.topping, topping.id)}
                    variant="secondary"
                    fullWidth
                  />
                ))}
              </View>
            ) : null}

            {mode.kind === "less" ? (
              <View style={styles.list}>
                {lifted.length === 0 ? (
                  <>
                    <ThemedText variant="bodySmall" tone="secondary">
                      {t("feedback.less.none")}
                    </ThemedText>
                    <ThemedButton label={t("feedback.dismiss")} onPress={dismiss} variant="secondary" fullWidth />
                    <ThemedButton label={t("feedback.avoid")} onPress={() => setMode({ kind: "avoid" })} variant="secondary" fullWidth />
                  </>
                ) : (
                  <>
                    <ThemedText variant="bodySmall" tone="secondary">
                      {t("feedback.less.body")}
                    </ThemedText>
                    {lifted.map((topping) => (
                      <ThemedButton
                        key={topping.id}
                        label={stepLabel(t, topping)}
                        onPress={() => stepDown(topping.id)}
                        variant="outline"
                        fullWidth
                      />
                    ))}
                  </>
                )}
              </View>
            ) : null}

            {mode.kind === "avoid" ? (
              <View style={styles.list}>
                <ThemedText variant="bodySmall" tone="secondary">
                  {t("feedback.avoid.body")}
                </ThemedText>
                {avoidOptions.length === 0 ? (
                  <ThemedText variant="bodySmall" tone="secondary">
                    {t("feedback.avoid.none")}
                  </ThemedText>
                ) : (
                  avoidOptions.map((option) => (
                    <ThemedButton
                      key={`${option.kind}:${option.target}`}
                      haptic="none"
                      label={`${t(`feedback.avoid.kind.${option.source === "topic" ? "keyword" : option.source}` as TranslationKey)} · ${option.label}`}
                      onPress={() => confirmAvoid(option)}
                      variant="outline"
                      fullWidth
                    />
                  ))
                )}
              </View>
            ) : null}

            {mode.kind !== "menu" ? (
              <ThemedButton
                label={t("common.back")}
                onPress={() => setMode({ kind: "menu" })}
                variant="ghost"
                fullWidth
              />
            ) : null}
            <ThemedText variant="caption" tone="tertiary">
              {t("feedback.localOnly")}
            </ThemedText>
            <ThemedButton label={t("common.close")} onPress={onClose} variant="ghost" fullWidth />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/**
 * The toppings 「少一點」 can step down. From the diagnostic when there is one;
 * otherwise only what can be established exactly from the post itself — its
 * author and its form. A semantic topping without a reading is left out rather
 * than guessed at.
 */
function liftedToppings(
  toppings: readonly Topping[],
  explanation: ReturnType<typeof readExplanation>,
  post: Post,
): Topping[] {
  if (explanation) {
    const ids = new Set(toppingsThatLifted(explanation).map((item) => item.toppingId));
    return toppings.filter((topping) => ids.has(topping.id));
  }
  const formats = formatTargetsOf(post) as string[];
  return toppings.filter(
    (topping) =>
      (topping.kind === "person" &&
        topping.target.trim().normalize("NFKC") === post.author.id.trim().normalize("NFKC")) ||
      (topping.kind === "format" && formats.includes(topping.target)),
  );
}

function stepLabel(t: ReturnType<typeof useT>, topping: Topping): string {
  const strength = (value: ToppingStrength) =>
    t(`cups.topping.strength.${value}` as TranslationKey);
  const next = nextWeakerStrength(topping.strength);
  return next === null
    ? t("feedback.less.remove", { label: topping.label })
    : t("feedback.less.step", {
        from: strength(topping.strength),
        label: topping.label,
        to: strength(next),
      });
}

function localId(prefix: string): string {
  const randomUUID = (
    globalThis as { crypto?: { randomUUID?: () => string } }
  ).crypto?.randomUUID?.();
  return `${prefix}_${randomUUID?.replace(/-/g, "") ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  sheet: {
    maxHeight: "85%",
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
  },
  content: {
    gap: Spacing.md,
    padding: Spacing.xl,
    paddingBottom: Spacing.xxl + Size.minBottomClearance,
  },
  list: {
    gap: Spacing.xs,
  },
  option: {
    gap: Spacing.xxs,
  },
});
