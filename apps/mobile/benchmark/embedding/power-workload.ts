import { Directory, File, Paths } from "expo-file-system";
import { AppState } from "react-native";
import goldenFixtures from "../../libs/ml/fixtures/golden-pairs.json";
import { embeddingArtifactManifest } from "../../libs/ml/manifest";
import { OrtEmbeddingRuntime } from "../../libs/ml/ort-runtime";
import type {
  EmbeddingInput,
  EmbeddingModelSession,
} from "../../libs/ml/types";
import { exportBenchmarkText } from "../../modules/embedding-benchmark";
import { loadBenchmarkInputs, measuredDevice } from "./device-runner";
import { embedInChunks } from "./measurements";

export const POWER_WORKLOAD_DURATION_MS = 60 * 60 * 1_000;

export interface PowerWorkloadEvidence {
  actualDurationMs: number;
  batchCount: number;
  configuredDurationMs: number;
  finishedAt: string;
  hardwareIdentifier: string;
  modelVersion: string;
  os: "android" | "ios";
  physicalDevice: true;
  postCountPerBatch: 60;
  schemaVersion: 1;
  startedAt: string;
  status: "aborted" | "complete" | "failed";
}

const directory = new Directory(Paths.document, "embedding-benchmark");
const evidenceFile = new File(directory, "power-workload.json");
let exportedEvidencePath: string | null = null;

function writeEvidence(value: PowerWorkloadEvidence): void {
  directory.create({ idempotent: true, intermediates: true });
  evidenceFile.create({ intermediates: true, overwrite: true });
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  evidenceFile.write(contents);
  exportedEvidencePath = exportBenchmarkText("power-workload.json", contents);
}

export function powerWorkloadEvidenceUri(): string {
  return exportedEvidencePath ?? evidenceFile.uri;
}

export async function runBackgroundBatchPowerWorkload(
  options: {
    durationMs?: number;
    onBatch?: (batchCount: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<PowerWorkloadEvidence> {
  const durationMs = options.durationMs ?? POWER_WORKLOAD_DURATION_MS;
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error("Power workload duration must be positive");
  }
  const manifest = embeddingArtifactManifest;
  const device = measuredDevice();
  const inputs: EmbeddingInput[] = goldenFixtures.pairs
    .slice(0, 60)
    .map((pair) => ({
      role: "document",
      text: pair.positive,
    }));
  const runtime = new OrtEmbeddingRuntime();
  let session: EmbeddingModelSession | null = null;
  const startedAt = new Date();
  const startedAtMonotonic = performance.now();
  let batchCount = 0;
  let failure: unknown;
  let failed = false;
  let leftForeground = AppState.currentState !== "active";
  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state !== "active") leftForeground = true;
  });
  let status: PowerWorkloadEvidence["status"] = "failed";
  writeEvidence({
    actualDurationMs: 0,
    batchCount: 0,
    configuredDurationMs: durationMs,
    finishedAt: startedAt.toISOString(),
    hardwareIdentifier: device.hardwareIdentifier,
    modelVersion: manifest.model.version,
    os: device.os,
    physicalDevice: true,
    postCountPerBatch: 60,
    schemaVersion: 1,
    startedAt: startedAt.toISOString(),
    status,
  });
  try {
    if (manifest.buildStatus !== "ready") {
      throw new Error("Embedding artifact manifest is unbuilt");
    }
    if (inputs.length !== 60) {
      throw new Error("Power workload requires 60 golden documents");
    }
    const { files, tokenizer } = await loadBenchmarkInputs(manifest);
    session = await runtime.createSession(files.files.model.path);
    while (
      performance.now() - startedAtMonotonic < durationMs &&
      !options.signal?.aborted &&
      !leftForeground
    ) {
      await embedInChunks({ inputs, session, tokenizer });
      batchCount += 1;
      options.onBatch?.(batchCount);
    }
    if (leftForeground) {
      throw new Error(
        "Power workload left the foreground and is not a continuous measurement",
      );
    }
    status = options.signal?.aborted ? "aborted" : "complete";
  } catch (error) {
    failed = true;
    failure = error;
  }

  if (session) {
    try {
      await session.release();
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  }
  appStateSubscription.remove();

  if (failed) status = "failed";
  const evidence: PowerWorkloadEvidence = {
    actualDurationMs: performance.now() - startedAtMonotonic,
    batchCount,
    configuredDurationMs: durationMs,
    finishedAt: new Date().toISOString(),
    hardwareIdentifier: device.hardwareIdentifier,
    modelVersion: manifest.model.version,
    os: device.os,
    physicalDevice: true,
    postCountPerBatch: 60,
    schemaVersion: 1,
    startedAt: startedAt.toISOString(),
    status,
  };
  writeEvidence(evidence);

  if (failed) {
    if (failure instanceof Error) throw failure;
    throw new Error("Background batch power workload failed", {
      cause: failure,
    });
  }
  return evidence;
}
