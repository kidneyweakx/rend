import { POST_MAX_LENGTH } from "@repo/core";
import Constants from "expo-constants";
import { AppState, Platform } from "react-native";
import { VerifiedArtifactProvider } from "../../libs/ml/artifact-provider";
import { cosineSimilarity } from "../../libs/ml/embedding-adapter";
import { ExpoArtifactFileStore } from "../../libs/ml/expo-artifact-store";
import goldenFixtures from "../../libs/ml/fixtures/golden-pairs.json";
import { embeddingArtifactManifest } from "../../libs/ml/manifest";
import { MobileTokenizerProvider } from "../../libs/ml/mobile-tokenizer";
import { OrtEmbeddingRuntime } from "../../libs/ml/ort-runtime";
import type {
  EmbeddingInput,
  EmbeddingModelSession,
  ReadyEmbeddingArtifactManifest,
  Tokenizer,
} from "../../libs/ml/types";
import {
  getHardwareIdentifier,
  getResidentSetSizeBytes,
  isPhysicalDevice,
} from "../../modules/embedding-benchmark";
import { embedInChunks, exactPostMaxInput } from "./measurements";
import {
  createBenchmarkReport,
  finishReport,
  percentile95,
  recordFailure,
  recordMeasurement,
  recordUnmeasured,
  wilsonLower95,
  type BenchmarkDevice,
  type EmbeddingBenchmarkReport,
  type GateRowId,
} from "./report";
import { benchmarkReportUri, writeBenchmarkReport } from "./report-store";

const COLD_SESSION_SAMPLE_COUNT = 20;
const WORST_CASE_SAMPLE_COUNT = 20;
const BATCH_SAMPLE_COUNT = 10;
const MINIMUM_GOLDEN_PAIRS = 200;
const MINIMUM_HARD_NEGATIVES = 60;
const LONG_FRAME_MS = 50;

interface GoldenPair {
  anchor: string;
  coverage: string[];
  id: string;
  negative: string;
  positive: string;
}

export type BenchmarkProgress = "preparing" | GateRowId | "finished";

export interface FrameEvidence {
  frameIntervalsMs: number[];
  framesOver50Ms: number;
  longestFrameMs: number | null;
}

export interface DeviceEmbeddingBenchmarkResult {
  frameEvidence: FrameEvidence;
  report: EmbeddingBenchmarkReport;
  reportUri: string;
}

export class DeviceEmbeddingBenchmarkError extends Error {
  readonly result: DeviceEmbeddingBenchmarkResult;

  constructor(message: string, result: DeviceEmbeddingBenchmarkResult) {
    super(message);
    this.name = "DeviceEmbeddingBenchmarkError";
    this.result = result;
  }
}

export function measuredDevice(): BenchmarkDevice {
  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    throw new Error("Embedding gate requires a physical iOS or Android device");
  }
  if (!isPhysicalDevice()) {
    throw new Error(
      "Embedding gate refuses simulator or emulator measurements",
    );
  }
  const deviceName =
    Platform.OS === "android"
      ? `${Platform.constants.Manufacturer} ${Platform.constants.Model}`.trim()
      : Constants.deviceName;
  const osVersion =
    Platform.OS === "android"
      ? Platform.constants.Release
      : Platform.constants.osVersion;
  const hardwareIdentifier = getHardwareIdentifier();
  if (!hardwareIdentifier) {
    throw new Error("Embedding gate requires a native hardware identifier");
  }
  return {
    appVersion: Constants.expoConfig?.version ?? null,
    deviceName: deviceName ?? null,
    hardwareIdentifier,
    os: Platform.OS,
    osVersion,
    physicalDevice: true,
  };
}

function elapsed(start: number): number {
  return performance.now() - start;
}

function errorReason(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0)
    return error.message;
  return "unknown_benchmark_error";
}

function startRssMonitor(): {
  baseline: number | null;
  peak: () => number | null;
  sampleCount: () => number;
  sample: () => void;
  stop: () => void;
} {
  const baseline = getResidentSetSizeBytes();
  let peak = baseline;
  let sampleCount = baseline === null ? 0 : 1;
  const sample = () => {
    const value = getResidentSetSizeBytes();
    if (value === null) return;
    sampleCount += 1;
    peak = peak === null ? value : Math.max(peak, value);
  };
  const interval = setInterval(sample, 25);
  return {
    baseline,
    peak: () => peak,
    sample,
    sampleCount: () => sampleCount,
    stop: () => {
      clearInterval(interval);
      sample();
    },
  };
}

function startFrameMonitor(): { stop: () => Promise<FrameEvidence> } {
  const samples: number[] = [];
  let active = true;
  let handle: number | null = null;
  let previous: number | null = null;
  const tick = (timestamp: number) => {
    if (!active) return;
    if (previous !== null) samples.push(timestamp - previous);
    previous = timestamp;
    handle = requestAnimationFrame(tick);
  };
  handle = requestAnimationFrame(tick);

  return {
    async stop() {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      active = false;
      if (handle !== null) cancelAnimationFrame(handle);
      const longestFrameMs = samples.length > 0 ? Math.max(...samples) : null;
      return {
        frameIntervalsMs: samples,
        framesOver50Ms: samples.filter((sample) => sample > LONG_FRAME_MS)
          .length,
        longestFrameMs,
      };
    },
  };
}

export async function loadBenchmarkInputs(
  manifest: ReadyEmbeddingArtifactManifest,
): Promise<{
  files: Awaited<ReturnType<VerifiedArtifactProvider["prepare"]>> & {
    kind: "ready";
  };
  tokenizer: Tokenizer;
}> {
  const provider = new VerifiedArtifactProvider(
    new ExpoArtifactFileStore(manifest),
  );
  const files = await provider.prepare(manifest);
  if (files.kind !== "ready") {
    throw new Error(`artifact_prepare_${files.kind}`);
  }
  const tokenizer = await new MobileTokenizerProvider(manifest).load(
    files.files,
  );
  return { files, tokenizer };
}

function saveMeasuredRow(
  report: EmbeddingBenchmarkReport,
  onProgress: ((progress: BenchmarkProgress) => void) | undefined,
  row: GateRowId,
): void {
  writeBenchmarkReport(report);
  onProgress?.(row);
}

export async function runDeviceEmbeddingBenchmark(
  options: {
    onProgress?: (progress: BenchmarkProgress) => void;
  } = {},
): Promise<DeviceEmbeddingBenchmarkResult> {
  const manifest = embeddingArtifactManifest;
  const report = createBenchmarkReport({
    device: measuredDevice(),
    modelVersion: manifest.model.version,
  });
  recordUnmeasured(
    report,
    "compressed_download_increment_bytes",
    "requires_baseline_and_candidate_release_archives",
  );
  recordUnmeasured(
    report,
    "background_batch_power",
    "requires_external_device_energy_trace",
  );
  writeBenchmarkReport(report);
  options.onProgress?.("preparing");

  const emptyFrameEvidence: FrameEvidence = {
    frameIntervalsMs: [],
    framesOver50Ms: 0,
    longestFrameMs: null,
  };
  if (manifest.buildStatus !== "ready") {
    recordFailure(report, "model_tokenizer_install_bytes", "manifest_unbuilt");
    finishReport(report);
    writeBenchmarkReport(report);
    const result = {
      frameEvidence: emptyFrameEvidence,
      report,
      reportUri: benchmarkReportUri(),
    };
    throw new DeviceEmbeddingBenchmarkError(
      "Embedding artifact manifest is unbuilt",
      result,
    );
  }

  let activeRow: GateRowId = "model_tokenizer_install_bytes";
  let activeSession: EmbeddingModelSession | null = null;
  let frameEvidence = emptyFrameEvidence;
  let frameMonitor: ReturnType<typeof startFrameMonitor> | null = null;
  let rssMonitor: ReturnType<typeof startRssMonitor> | null = null;
  let inferenceSuiteFinished = false;
  let leftForeground = AppState.currentState !== "active";
  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state !== "active") leftForeground = true;
  });
  let caught: unknown = null;

  try {
    const { files, tokenizer } = await loadBenchmarkInputs(manifest);
    const installedBytes =
      files.files.model.byteSize +
      files.files.tokenizerConfig.byteSize +
      files.files.vocabulary.byteSize;
    recordMeasurement(report, "model_tokenizer_install_bytes", {
      evidence: {
        configBytes: files.files.tokenizerConfig.byteSize,
        manifestDeclaredBytes: manifest.gate.measuredInstallBytes,
        modelBytes: files.files.model.byteSize,
        vocabularyBytes: files.files.vocabulary.byteSize,
      },
      method: "checksum-verified persistent artifact file sizes",
      sampleCount: 3,
      value: installedBytes,
    });
    saveMeasuredRow(
      report,
      options.onProgress,
      "model_tokenizer_install_bytes",
    );

    const runtime = new OrtEmbeddingRuntime();
    rssMonitor = startRssMonitor();
    frameMonitor = startFrameMonitor();

    activeRow = "cold_session_create_p95_ms";
    const coldSessionSamples: number[] = [];
    for (let index = 0; index < COLD_SESSION_SAMPLE_COUNT; index += 1) {
      const startedAt = performance.now();
      const session = await runtime.createSession(files.files.model.path);
      coldSessionSamples.push(elapsed(startedAt));
      rssMonitor.sample();
      await session.release();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    recordMeasurement(report, activeRow, {
      evidence: {
        samplesMsJson: JSON.stringify(coldSessionSamples),
        sessionsReleasedBetweenSamples: true,
      },
      method:
        "new ORT InferenceSession per sample after explicit prior-session release",
      sampleCount: coldSessionSamples.length,
      value: percentile95(coldSessionSamples),
    });
    saveMeasuredRow(report, options.onProgress, activeRow);

    activeSession = await runtime.createSession(files.files.model.path);
    rssMonitor.sample();
    const pairs = goldenFixtures.pairs as readonly GoldenPair[];
    const hardNegativePairIds = new Set(
      pairs
        .filter((pair) => pair.coverage.includes("hard-negative"))
        .map((pair) => pair.id),
    );
    if (pairs.length < MINIMUM_GOLDEN_PAIRS) {
      activeRow = "golden_wilson_lower_percent";
      throw new Error(
        `golden_pair_count_${pairs.length}_below_${MINIMUM_GOLDEN_PAIRS}`,
      );
    }
    if (hardNegativePairIds.size < MINIMUM_HARD_NEGATIVES) {
      activeRow = "golden_wilson_lower_percent";
      throw new Error(
        `golden_hard_negative_count_${hardNegativePairIds.size}_below_${MINIMUM_HARD_NEGATIVES}`,
      );
    }
    const documentInputs = pairs.flatMap((pair) => [
      { role: "document" as const, text: pair.positive },
      { role: "document" as const, text: pair.negative },
    ]);

    activeRow = "corpus_embedding_p95_ms";
    const documentSamples: number[] = [];
    const documentEmbeddings: Float32Array[] = [];
    for (const input of documentInputs) {
      const startedAt = performance.now();
      const output = await activeSession.run(tokenizer.encodeBatch([input]));
      documentSamples.push(elapsed(startedAt));
      const embedding = output[0];
      if (!embedding)
        throw new Error("single_document_inference_returned_no_embedding");
      documentEmbeddings.push(embedding);
      rssMonitor.sample();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    recordMeasurement(report, activeRow, {
      evidence: {
        corpus: "golden positive and negative documents",
        samplesMsJson: JSON.stringify(documentSamples),
      },
      method:
        "end-to-end TypeScript tokenization plus one-post native ORT inference",
      sampleCount: documentSamples.length,
      value: percentile95(documentSamples),
    });
    saveMeasuredRow(report, options.onProgress, activeRow);

    activeRow = "worst_case_420_ms";
    const worstCaseInput = exactPostMaxInput();
    if (worstCaseInput.length !== POST_MAX_LENGTH) {
      throw new Error("worst_case_input_is_not_exactly_POST_MAX_LENGTH");
    }
    const worstCaseSamples: number[] = [];
    for (let index = 0; index < WORST_CASE_SAMPLE_COUNT; index += 1) {
      const startedAt = performance.now();
      await activeSession.run(
        tokenizer.encodeBatch([{ role: "document", text: worstCaseInput }]),
      );
      worstCaseSamples.push(elapsed(startedAt));
      rssMonitor.sample();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    recordMeasurement(report, activeRow, {
      evidence: {
        characterCount: worstCaseInput.length,
        samplesMsJson: JSON.stringify(worstCaseSamples),
      },
      method: "maximum end-to-end latency across exact 420-character inputs",
      sampleCount: worstCaseSamples.length,
      value: Math.max(...worstCaseSamples),
    });
    saveMeasuredRow(report, options.onProgress, activeRow);

    activeRow = "batch_60_wall_ms";
    const batchInputs: EmbeddingInput[] = pairs.slice(0, 60).map((pair) => ({
      role: "document",
      text: pair.positive,
    }));
    if (batchInputs.length !== 60)
      throw new Error("golden_corpus_has_fewer_than_60_posts");
    const batchSamples: number[] = [];
    for (let index = 0; index < BATCH_SAMPLE_COUNT; index += 1) {
      const startedAt = performance.now();
      await embedInChunks({
        inputs: batchInputs,
        session: activeSession,
        tokenizer,
      });
      batchSamples.push(elapsed(startedAt));
      rssMonitor.sample();
    }
    recordMeasurement(report, activeRow, {
      evidence: {
        chunkSize: 8,
        postCount: batchInputs.length,
        samplesMsJson: JSON.stringify(batchSamples),
      },
      method:
        "p95 of 60-post runs using native batches of 8 with a JS yield between chunks",
      sampleCount: batchSamples.length,
      value: percentile95(batchSamples),
    });
    saveMeasuredRow(report, options.onProgress, activeRow);

    activeRow = "golden_wilson_lower_percent";
    const anchorEmbeddings = await embedInChunks({
      inputs: pairs.map((pair) => ({ role: "query", text: pair.anchor })),
      session: activeSession,
      tokenizer,
    });
    const failedPairIds: string[] = [];
    let successes = 0;
    let hardNegativeSuccesses = 0;
    for (let index = 0; index < pairs.length; index += 1) {
      const pair = pairs[index];
      const anchor = anchorEmbeddings[index];
      const positive = documentEmbeddings[index * 2];
      const negative = documentEmbeddings[index * 2 + 1];
      if (!pair || !anchor || !positive || !negative) {
        throw new Error("golden_embedding_alignment_failed");
      }
      if (
        cosineSimilarity(anchor, positive) > cosineSimilarity(anchor, negative)
      ) {
        successes += 1;
        if (hardNegativePairIds.has(pair.id)) hardNegativeSuccesses += 1;
      } else {
        failedPairIds.push(pair.id);
      }
    }
    const wilsonLowerPercent = wilsonLower95(successes, pairs.length) * 100;
    recordMeasurement(report, activeRow, {
      evidence: {
        confidencePercent: 95,
        failedPairIdsJson: JSON.stringify(failedPairIds),
        hardNegativePairCount: hardNegativePairIds.size,
        hardNegativeSuccesses,
        observedAgreementPercent: (successes / pairs.length) * 100,
        successes,
        trials: pairs.length,
      },
      method:
        "positive cosine > negative cosine; two-sided 95% Wilson score lower bound",
      sampleCount: pairs.length,
      value: wilsonLowerPercent,
    });
    saveMeasuredRow(report, options.onProgress, activeRow);
    inferenceSuiteFinished = true;
  } catch (error) {
    caught = error;
    recordFailure(report, activeRow, errorReason(error));
  } finally {
    if (activeSession) {
      try {
        await activeSession.release();
      } catch (error) {
        caught ??= error;
      }
    }
    if (rssMonitor) {
      rssMonitor.stop();
      const peak = rssMonitor.peak();
      if (
        inferenceSuiteFinished &&
        rssMonitor.baseline !== null &&
        peak !== null
      ) {
        recordMeasurement(report, "peak_additional_rss_bytes", {
          evidence: {
            baselineRssBytes: rssMonitor.baseline,
            peakRssBytes: peak,
            samplingIntervalMs: 25,
          },
          method:
            "native process RSS sampled before and throughout session creation and inference",
          sampleCount: rssMonitor.sampleCount(),
          value: Math.max(0, peak - rssMonitor.baseline),
        });
      } else {
        recordUnmeasured(
          report,
          "peak_additional_rss_bytes",
          rssMonitor.baseline === null
            ? "native_rss_probe_unavailable"
            : "inference_suite_incomplete",
        );
      }
    }
    if (frameMonitor) frameEvidence = await frameMonitor.stop();
    appStateSubscription.remove();
    if (leftForeground) {
      caught ??= new Error("benchmark_left_foreground");
      for (const row of [
        "cold_session_create_p95_ms",
        "corpus_embedding_p95_ms",
        "worst_case_420_ms",
        "batch_60_wall_ms",
        "golden_wilson_lower_percent",
        "peak_additional_rss_bytes",
        "visible_long_frames",
      ] as const) {
        recordFailure(report, row, "benchmark_left_foreground");
      }
    } else {
      recordUnmeasured(
        report,
        "visible_long_frames",
        "awaiting_human_scroll_observation",
      );
    }
    finishReport(report);
    writeBenchmarkReport(report);
  }

  const result = { frameEvidence, report, reportUri: benchmarkReportUri() };
  if (caught)
    throw new DeviceEmbeddingBenchmarkError(errorReason(caught), result);
  options.onProgress?.("finished");
  return result;
}

export function recordVisibleLongFrameObservation(
  result: DeviceEmbeddingBenchmarkResult,
  visibleLongFrames: boolean,
): void {
  recordMeasurement(result.report, "visible_long_frames", {
    evidence: {
      automatedFrameSampleCount: result.frameEvidence.frameIntervalsMs.length,
      automatedFramesOver50Ms: result.frameEvidence.framesOver50Ms,
      automatedIntervalsMsJson: JSON.stringify(
        result.frameEvidence.frameIntervalsMs,
      ),
      automatedLongestFrameMs: result.frameEvidence.longestFrameMs,
      observedAt: new Date().toISOString(),
    },
    method:
      "owner-observed scrolling during the measured inference suite; rAF timings retained as evidence",
    sampleCount: 1,
    value: visibleLongFrames,
  });
  writeBenchmarkReport(result.report);
}
