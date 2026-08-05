import { useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ThemedButton,
  ThemedSurface,
  ThemedText,
} from "../../components/themed";
import { Spacing, bottomPad } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import {
  useI18n,
  useT,
  type TFunction,
  type TranslationKey,
} from "../../libs/i18n";
import {
  DeviceEmbeddingBenchmarkError,
  recordVisibleLongFrameObservation,
  runDeviceEmbeddingBenchmark,
  type BenchmarkProgress,
  type DeviceEmbeddingBenchmarkResult,
} from "./device-runner";
import { gateRowIds, type GateRow, type GateRowId } from "./report";
import {
  powerWorkloadEvidenceUri,
  runBackgroundBatchPowerWorkload,
} from "./power-workload";

const ROW_LABELS: Record<GateRowId, TranslationKey> = {
  background_batch_power: "benchmark.embedding.row.power",
  batch_60_wall_ms: "benchmark.embedding.row.batch",
  cold_session_create_p95_ms: "benchmark.embedding.row.cold",
  compressed_download_increment_bytes: "benchmark.embedding.row.download",
  corpus_embedding_p95_ms: "benchmark.embedding.row.corpus",
  golden_wilson_lower_percent: "benchmark.embedding.row.golden",
  model_tokenizer_install_bytes: "benchmark.embedding.row.install",
  peak_additional_rss_bytes: "benchmark.embedding.row.rss",
  visible_long_frames: "benchmark.embedding.row.frames",
  worst_case_420_ms: "benchmark.embedding.row.worst",
};

function progressKey(progress: BenchmarkProgress): TranslationKey {
  switch (progress) {
    case "preparing":
      return "benchmark.embedding.progress.preparing";
    case "model_tokenizer_install_bytes":
      return "benchmark.embedding.progress.install";
    case "cold_session_create_p95_ms":
      return "benchmark.embedding.progress.cold";
    case "corpus_embedding_p95_ms":
      return "benchmark.embedding.progress.corpus";
    case "worst_case_420_ms":
      return "benchmark.embedding.progress.worst";
    case "batch_60_wall_ms":
      return "benchmark.embedding.progress.batch";
    case "golden_wilson_lower_percent":
      return "benchmark.embedding.progress.golden";
    case "finished":
      return "benchmark.embedding.progress.finished";
    default:
      return "benchmark.embedding.progress.preparing";
  }
}

function formatNumber(
  value: number,
  locale: string,
  maximumFractionDigits = 3,
): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);
}

function measuredValue(
  t: TFunction,
  row: Extract<GateRow, { status: "measured" }>,
  locale: string,
) {
  if (row.unit === "boolean") {
    return t(
      row.value
        ? "benchmark.embedding.value.visible"
        : "benchmark.embedding.value.notVisible",
    );
  }
  const value = row.value as number;
  if (row.unit === "bytes") {
    return t("benchmark.embedding.value.bytes", {
      bytes: formatNumber(value, locale, 0),
      mib: formatNumber(value / (1024 * 1024), locale),
    });
  }
  if (row.unit === "milliseconds") {
    return t("benchmark.embedding.value.ms", {
      value: formatNumber(value, locale),
    });
  }
  if (row.unit === "percent") {
    return t("benchmark.embedding.value.percent", {
      value: formatNumber(value, locale),
    });
  }
  return t("benchmark.embedding.value.power", {
    value: formatNumber(value, locale),
  });
}

function statusLabel(t: TFunction, row: GateRow): string {
  if (row.status === "unmeasured")
    return t("benchmark.embedding.status.unmeasured");
  if (row.status === "failed") return t("benchmark.embedding.status.failed");
  if (row.passes === true) return t("benchmark.embedding.status.pass");
  if (row.passes === false) return t("benchmark.embedding.status.fail");
  return t("benchmark.embedding.status.measured");
}

function statusTone(row: GateRow): "error" | "secondary" | "success" {
  if (
    row.status === "failed" ||
    (row.status === "measured" && row.passes === false)
  ) {
    return "error";
  }
  return row.status === "measured" ? "success" : "secondary";
}

export default function EmbeddingBenchmarkScreen() {
  const t = useT();
  const { language } = useI18n();
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const locale = language === "zh-Hant" ? "zh-TW" : "en";
  const [progress, setProgress] = useState<BenchmarkProgress | null>(null);
  const [result, setResult] = useState<DeviceEmbeddingBenchmarkResult | null>(
    null,
  );
  const [runState, setRunState] = useState<
    "idle" | "running" | "complete" | "failed"
  >("idle");
  const [observationSaved, setObservationSaved] = useState(false);
  const [powerBatches, setPowerBatches] = useState(0);
  const [powerState, setPowerState] = useState<
    "idle" | "running" | "complete" | "aborted" | "failed"
  >("idle");
  const powerAbortController = useRef<AbortController | null>(null);
  const rows = useMemo(
    () =>
      result
        ? gateRowIds().map((id) => [id, result.report.rows[id]] as const)
        : [],
    [result],
  );

  const run = async () => {
    if (runState === "running" || powerState === "running") return;
    setRunState("running");
    setObservationSaved(false);
    setResult(null);
    try {
      const next = await runDeviceEmbeddingBenchmark({
        onProgress: setProgress,
      });
      setResult(next);
      setRunState("complete");
    } catch (error) {
      if (error instanceof DeviceEmbeddingBenchmarkError)
        setResult(error.result);
      setRunState("failed");
    }
  };

  const saveObservation = (visibleLongFrames: boolean) => {
    if (!result) return;
    recordVisibleLongFrameObservation(result, visibleLongFrames);
    setResult({
      ...result,
      report: { ...result.report, rows: { ...result.report.rows } },
    });
    setObservationSaved(true);
  };

  const runPowerWorkload = async () => {
    if (runState === "running" || powerState === "running") return;
    const controller = new AbortController();
    powerAbortController.current = controller;
    setPowerBatches(0);
    setPowerState("running");
    try {
      const evidence = await runBackgroundBatchPowerWorkload({
        onBatch: setPowerBatches,
        signal: controller.signal,
      });
      setPowerState(evidence.status === "complete" ? "complete" : "aborted");
    } catch {
      setPowerState("failed");
    } finally {
      powerAbortController.current = null;
    }
  };

  const canRecordObservation =
    result?.report.rows.batch_60_wall_ms.status === "measured" &&
    runState !== "running";

  return (
    <>
      <Stack.Screen options={{ title: t("benchmark.embedding.title") }} />
      <ScrollView
        style={{ backgroundColor: theme.background.primary }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <ThemedText variant="bodyMedium" tone="secondary">
          {t("benchmark.embedding.subtitle")}
        </ThemedText>
        <ThemedSurface padded variant="sunken" style={styles.helpCard}>
          <ThemedText variant="bodySmall" tone="secondary">
            {t("benchmark.embedding.scrollHelp")}
          </ThemedText>
        </ThemedSurface>

        <ThemedButton
          fullWidth
          disabled={powerState === "running"}
          loading={runState === "running"}
          label={
            runState === "running"
              ? t("benchmark.embedding.running")
              : result
                ? t("benchmark.embedding.runAgain")
                : t("benchmark.embedding.run")
          }
          onPress={() => void run()}
        />

        {progress ? (
          <ThemedText variant="bodySmall" tone="accent">
            {t(progressKey(progress))}
          </ThemedText>
        ) : null}
        {runState === "failed" ? (
          <ThemedText variant="bodySmall" tone="error">
            {t("benchmark.embedding.error")}
          </ThemedText>
        ) : null}

        {rows.map(([id, row]) => (
          <ThemedSurface key={id} padded style={styles.row}>
            <View style={styles.rowHeader}>
              <ThemedText variant="titleSmall" style={styles.rowLabel}>
                {t(ROW_LABELS[id])}
              </ThemedText>
              <ThemedText variant="caption" tone={statusTone(row)}>
                {statusLabel(t, row)}
              </ThemedText>
            </View>
            {row.status === "measured" ? (
              <ThemedText variant="bodySmall" tone="secondary" selectable>
                {measuredValue(t, row, locale)}
              </ThemedText>
            ) : null}
          </ThemedSurface>
        ))}

        {canRecordObservation ? (
          <View style={styles.observationButtons}>
            <ThemedButton
              fullWidth
              label={t("benchmark.embedding.observedSmooth")}
              onPress={() => saveObservation(false)}
              variant="outline"
            />
            <ThemedButton
              fullWidth
              label={t("benchmark.embedding.observedLongFrame")}
              onPress={() => saveObservation(true)}
              variant="secondary"
            />
          </View>
        ) : null}
        {observationSaved ? (
          <ThemedText variant="bodySmall" tone="success">
            {t("benchmark.embedding.observationSaved")}
          </ThemedText>
        ) : null}

        <ThemedSurface padded variant="sunken" style={styles.helpCard}>
          <ThemedText variant="bodySmall" tone="secondary">
            {t("benchmark.embedding.powerHelp")}
          </ThemedText>
          <ThemedButton
            fullWidth
            disabled={runState === "running"}
            label={
              powerState === "running"
                ? t("benchmark.embedding.powerStop")
                : t("benchmark.embedding.powerStart")
            }
            onPress={
              powerState === "running"
                ? () => powerAbortController.current?.abort()
                : () => void runPowerWorkload()
            }
            variant="secondary"
          />
          {powerState === "running" ? (
            <ThemedText variant="caption" tone="accent">
              {t("benchmark.embedding.powerRunning", { count: powerBatches })}
            </ThemedText>
          ) : null}
          {powerState === "complete" ? (
            <ThemedText variant="caption" tone="success">
              {t("benchmark.embedding.powerComplete")}
            </ThemedText>
          ) : null}
          {powerState === "aborted" ? (
            <ThemedText variant="caption" tone="secondary">
              {t("benchmark.embedding.powerAborted")}
            </ThemedText>
          ) : null}
          {powerState === "failed" ? (
            <ThemedText variant="caption" tone="error">
              {t("benchmark.embedding.error")}
            </ThemedText>
          ) : null}
          {powerState !== "idle" ? (
            <>
              <ThemedText variant="caption">
                {t("benchmark.embedding.powerEvidence")}
              </ThemedText>
              <ThemedText selectable variant="caption" tone="secondary">
                {powerWorkloadEvidenceUri()}
              </ThemedText>
            </>
          ) : null}
        </ThemedSurface>

        {result ? (
          <ThemedSurface padded variant="outlined" style={styles.reportCard}>
            <ThemedText variant="titleSmall">
              {t("benchmark.embedding.report")}
            </ThemedText>
            <ThemedText selectable variant="caption" tone="secondary">
              {result.reportUri}
            </ThemedText>
          </ThemedSurface>
        ) : null}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.md,
    padding: Spacing.screenPadding,
  },
  helpCard: {
    gap: Spacing.xs,
  },
  observationButtons: {
    gap: Spacing.sm,
  },
  reportCard: {
    gap: Spacing.xs,
  },
  row: {
    gap: Spacing.xs,
  },
  rowHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: Spacing.sm,
    justifyContent: "space-between",
  },
  rowLabel: {
    flex: 1,
  },
});
