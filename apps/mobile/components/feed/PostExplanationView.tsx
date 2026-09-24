import { formatSource, parseSourceId, type Post } from "@repo/core";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Spacing } from "../../constants/DesignSystem";
import { relativeTime } from "../../libs/format";
import type { PostExplanation, ToppingExplanation } from "../../libs/feed/explain";
import { useT, type TFunction, type TranslationKey } from "../../libs/i18n";
import { ThemedButton, ThemedSurface, ThemedText } from "../themed";

/**
 * 「為什麼看到這篇」 (§14.2): human sentences first, numbers behind a
 * disclosure. Every line is read off the diagnostic the ranking pass produced;
 * nothing here re-derives a reason.
 *
 * Signs are written out (「+0.42」「−0.10」) rather than coloured, so a reader
 * who cannot tell red from green loses nothing (§17).
 */
export function PostExplanationView({
  currentRevision,
  explanation,
  post,
}: {
  currentRevision: number;
  explanation: PostExplanation | null;
  post: Post;
}) {
  const t = useT();
  const [advanced, setAdvanced] = useState(false);

  if (!explanation) {
    return (
      <ThemedSurface variant="sunken" padded style={styles.card}>
        <ThemedText variant="titleSmall">{t("feedback.why.none.title")}</ThemedText>
        <ThemedText variant="bodySmall" tone="secondary">
          {t("feedback.why.none.body")}
        </ThemedText>
      </ThemedSurface>
    );
  }

  const lines = [
    t("feedback.why.from", { sources: sourcesLine(t, explanation) }),
    ...explanation.toppings.map((topping) => toppingLine(t, topping)),
    explanation.contributions.lengthPenalty > 0
      ? t("feedback.why.ice.penalty", { ice: iceLabel(t, explanation.ice) })
      : t("feedback.why.ice.flat", { ice: iceLabel(t, explanation.ice) }),
    ...(explanation.contributions.exploreAffinity > 0
      ? [
          t("feedback.why.sweetness.explore", {
            sweetness: t(`cups.sweetness.${explanation.sweetness}` as TranslationKey),
          }),
        ]
      : []),
    t("feedback.why.freshness", {
      time: relativeTime(t, post.createdAt, explanation.rankedAt),
    }),
    t(`feedback.why.softness.${post.heat.level}` as TranslationKey),
  ];

  return (
    <ThemedSurface variant="sunken" padded style={styles.card}>
      {explanation.cupRevision !== currentRevision ? (
        <ThemedText variant="caption" tone="tertiary">
          {t("feedback.why.stale", { revision: explanation.cupRevision })}
        </ThemedText>
      ) : null}
      {explanation.fallbackReason ? (
        <ThemedText variant="caption" tone="tertiary">
          {t("feedback.why.fallback", {
            reason: t(
              `feed.modelFallback.reason.${explanation.fallbackReason}` as TranslationKey,
            ),
          })}
        </ThemedText>
      ) : null}
      {lines.map((line, index) => (
        <ThemedText key={index} variant="bodyMedium">
          {line}
        </ThemedText>
      ))}

      <ThemedButton
        label={advanced ? t("feedback.why.advanced.hide") : t("feedback.why.advanced")}
        onPress={() => setAdvanced((value) => !value)}
        size="sm"
        variant="ghost"
      />
      {advanced ? <AdvancedNumbers explanation={explanation} t={t} /> : null}
    </ThemedSurface>
  );
}

function AdvancedNumbers({
  explanation,
  t,
}: {
  explanation: PostExplanation;
  t: TFunction;
}) {
  const { contributions } = explanation;
  const rows = [
    t("feedback.why.advanced.score", { value: signed(explanation.score) }),
    t("feedback.why.advanced.freshness", { value: fixed(contributions.freshness) }),
    t("feedback.why.advanced.softness", { value: fixed(contributions.softness) }),
    t("feedback.why.advanced.exploreAffinity", {
      value: fixed(contributions.exploreAffinity),
    }),
    t("feedback.why.advanced.toppingMatches", {
      value: fixed(contributions.toppingMatches),
    }),
    t("feedback.why.advanced.personAndFormatToppings", {
      value: fixed(contributions.personAndFormatToppings),
    }),
    t("feedback.why.advanced.lengthPenalty", {
      value: fixed(contributions.lengthPenalty),
    }),
    ...explanation.toppings.flatMap((topping) =>
      topping.kind === "semantic" && topping.status === "read"
        ? [
            t("feedback.why.advanced.cosine", {
              label: topping.label,
              value: topping.cosine.toFixed(3),
            }),
          ]
        : [],
    ),
    t("feedback.why.advanced.versions", {
      model: explanation.modelVersion ?? t("feedback.why.advanced.noModel"),
      scoring: explanation.scoringVersion,
    }),
    t("feedback.why.advanced.reasons", {
      reasons: explanation.deliveryReasons.map((reason) => JSON.stringify(reason)).join(", "),
    }),
  ];
  return (
    <View style={styles.advanced}>
      {rows.map((row, index) => (
        <ThemedText key={index} selectable variant="caption" tone="secondary">
          {row}
        </ThemedText>
      ))}
    </View>
  );
}

function sourcesLine(t: TFunction, explanation: PostExplanation): string {
  const labels = explanation.deliveryReasons.map((reason) => {
    switch (reason.kind) {
      case "following":
        return t("feedback.why.source.following", { label: reason.label });
      case "subscribed_source": {
        const ref = parseSourceId(reason.sourceId);
        return t("feedback.why.source.channel", {
          label: ref ? formatSource(ref) : reason.sourceId,
        });
      }
      case "explore":
        return t("feedback.why.source.explore");
      default:
        // A supply path newer than this screen. Say that it came from somewhere
        // rather than naming a relationship we cannot read.
        return t("feedback.why.source.other");
    }
  });
  return [...new Set(labels)].join("、");
}

function toppingLine(t: TFunction, topping: ToppingExplanation): string {
  const label = topping.label;
  if (topping.kind !== "semantic") {
    return topping.status === "match"
      ? t("feedback.why.topping.match", { label })
      : t("feedback.why.topping.noMatch", { label });
  }
  if (topping.status === "suspended") {
    return t("feedback.why.topping.suspended", { label });
  }
  return t(`feedback.why.topping.${topping.standing}` as TranslationKey, { label });
}

function iceLabel(t: TFunction, ice: PostExplanation["ice"]): string {
  return t(`cups.ice.${ice}` as TranslationKey);
}

function fixed(value: number): string {
  return value.toFixed(2);
}

function signed(value: number): string {
  return value >= 0 ? `+${value.toFixed(2)}` : `−${Math.abs(value).toFixed(2)}`;
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.xs,
  },
  advanced: {
    gap: Spacing.xxs,
  },
});
